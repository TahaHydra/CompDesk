import { classifyNetworkError } from '@/lib/network-error';

type Provider = 'smtp' | 'graph';
type EmailFailure = {
    status: 'RETRYING' | 'FAILED' | 'UNCERTAIN';
    reason: string;
    retryAfterMs?: number;
};
const graphConnectionErrors = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT']);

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
