import { classifyNetworkError } from '@/lib/network-error';

type Provider = 'smtp' | 'graph';
type EmailFailure = {
    status: 'RETRYING' | 'FAILED' | 'UNCERTAIN';
    reason: string;
    retryAfterMs?: number;
};
const graphConnectionErrors = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']);

/** Claim and submission lease, measured on the database clock. */
export const EMAIL_LEASE_MS = 5 * 60_000;
/** Remaining claim lease required before a job may move to SENDING. */
export const EMAIL_MIN_SEND_LEASE_MS = 60_000;
/** Hard cap on one provider submission; stays well under the minimum lease. */
export const EMAIL_SEND_TIMEOUT_MS = 45_000;
/** Parallel submissions per replica; also the SMTP pool size. */
export const EMAIL_CONCURRENCY = 4;
/** Jobs one replica processes before yielding to cleanup and the next tick. */
export const EMAIL_TICK_LIMIT = 200;

/** Error class and code only; messages can carry addresses, bodies, or credentials. */
export function emailErrorIdentity(error: unknown) {
    const data = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>;
    const name = typeof data.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(data.name) ? data.name : 'UnknownError';
    // Prisma uses `code` for request errors and `errorCode` for connection errors (P1001...).
    const code = [data.code, data.errorCode, classifyNetworkError(error).code]
        .find((value): value is string => typeof value === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(value));
    return code ? { name, code } : { name };
}

export function nextEmailAttempt(attempts: number, now = Date.now(), retryAfterMs = 0) {
    return attempts >= 5 ? null : new Date(now + Math.max(retryAfterMs, 60_000 * 2 ** (attempts - 1)));
}

export function getEmailFailure(provider: Provider, error: unknown): EmailFailure {
    const data = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>;
    if (provider === 'graph') {
        const status = Number(data.httpStatus);
        if (status === 429) return { status: 'RETRYING', reason: 'GRAPH_THROTTLED', retryAfterMs: typeof data.retryAfterMs === 'number' ? data.retryAfterMs : undefined };
        if (data.graphPhase === 'token') {
            if (!status || status >= 500) return { status: 'RETRYING', reason: 'GRAPH_AUTH_UNAVAILABLE' } as const;
            return { status: 'FAILED', reason: 'AUTHENTICATION' } as const;
        }
        if (status === 401 || status === 403) return { status: 'FAILED', reason: 'AUTHENTICATION' } as const;
        if (status >= 400 && status < 500 && status !== 408) return { status: 'FAILED', reason: 'GRAPH_REJECTED' } as const;
        const code = classifyNetworkError(error).code;
        if (!status && code && graphConnectionErrors.has(code)) return { status: 'RETRYING', reason: 'GRAPH_CONNECTION_UNAVAILABLE' };
        return { status: 'UNCERTAIN', reason: 'OUTCOME_UNKNOWN' } as const;
    }

    const response = Number(data.responseCode);
    const failure = classifyNetworkError(error);
    if (response >= 400 && response < 500) return { status: 'RETRYING', reason: 'SMTP_TEMPORARY_REJECTION' } as const;
    if (failure.category === 'authentication') return { status: 'FAILED', reason: 'AUTHENTICATION' } as const;
    if (response >= 500 && response < 600) return { status: 'FAILED', reason: 'SMTP_REJECTED' } as const;
    if (failure.category === 'tls_certificate') return { status: 'FAILED', reason: 'TLS_CERTIFICATE' } as const;
    if (failure.category === 'dns') return { status: 'RETRYING', reason: 'DNS' } as const;
    if (failure.code === 'EACCES') return { status: 'FAILED', reason: 'NETWORK_ACCESS' } as const;
    // Nodemailer also uses CONN for idle timeouts and socket errors after DATA.
    const setupTimeout = data.timeoutType === 'CONNECT_TIMEOUT' || data.timeoutType === 'GREETING_TIMEOUT' || data.timeoutType === 'UPGRADE_TIMEOUT';
    const beforeData = typeof data.command === 'string' && /^(EHLO|HELO|STARTTLS|AUTH(?: .*)?|MAIL FROM|RCPT TO)$/.test(data.command);
    if (setupTimeout || beforeData || failure.code === 'ECONNREFUSED' || data.originalCode === 'ECONNREFUSED') {
        return { status: 'RETRYING', reason: failure.category === 'timeout' ? 'CONNECTION_TIMEOUT' : 'CONNECTION_FAILED' } as const;
    }
    return { status: 'UNCERTAIN', reason: 'OUTCOME_UNKNOWN' } as const;
}
