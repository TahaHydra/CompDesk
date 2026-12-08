import { getEmailFailure, nextEmailAttempt } from '@/lib/email-queue-policy';

it('retries an explicit temporary SMTP rejection without exposing the relay response', () => {
    expect(getEmailFailure('smtp', Object.assign(new Error('private@example.com'), { responseCode: 451 }))).toEqual({
        status: 'RETRYING', reason: 'SMTP_TEMPORARY_REJECTION',
    });
});

it('flags the Nodemailer socket timeout as uncertain even though it has the CONN label', () => {
    expect(getEmailFailure('smtp', { code: 'ETIMEDOUT', command: 'CONN', timeoutType: 'SOCKET_TIMEOUT' })).toEqual({
        status: 'UNCERTAIN', reason: 'OUTCOME_UNKNOWN',
    });
});

it('retries a known pre-submission connection refusal wrapped by Nodemailer', () => {
    expect(getEmailFailure('smtp', { code: 'ESOCKET', originalCode: 'ECONNREFUSED', command: 'CONN' })).toEqual({
        status: 'RETRYING', reason: 'CONNECTION_FAILED',
    });
});

it('stops retrying at the attempt limit', () => {
    expect(nextEmailAttempt(5, 0)).toBeNull();
    expect(nextEmailAttempt(3, 0)).toEqual(new Date(240_000));
});

it.each([
    ['ENOTFOUND', 'RETRYING', 'GRAPH_CONNECTION_UNAVAILABLE'],
    ['ECONNREFUSED', 'RETRYING', 'GRAPH_CONNECTION_UNAVAILABLE'],
    ['UND_ERR_CONNECT_TIMEOUT', 'RETRYING', 'GRAPH_CONNECTION_UNAVAILABLE'],
    ['UND_ERR_SOCKET', 'UNCERTAIN', 'OUTCOME_UNKNOWN'],
])('uses the Graph connection phase to classify %s', (code, status, reason) => {
    const error = new TypeError('fetch failed', { cause: Object.assign(new Error('network error'), { code }) });
    expect(getEmailFailure('graph', error)).toEqual({ status, reason });
});
