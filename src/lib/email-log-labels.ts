import type { EmailDeliveryState, EmailNotificationEvent } from '@prisma/client';

export const emailEventLabels: Record<EmailNotificationEvent, string> = {
    TICKET_CREATED: 'Ticket created',
    DEPARTMENT_TICKET_CREATED: 'New department ticket',
    TICKET_ASSIGNED: 'Ticket assigned',
    TICKET_UPDATED: 'Ticket updated',
    TICKET_ESCALATED: 'Ticket escalated',
    PUBLIC_COMMENT: 'New public reply',
    INTERNAL_NOTE: 'New internal note',
};

export const emailStateLabels: Record<EmailDeliveryState, string> = {
    QUEUED: 'Queued',
    SENDING: 'Sending',
    RETRYING: 'Retrying',
    ACCEPTED: 'Accepted by provider',
    FAILED: 'Failed',
    SKIPPED: 'Skipped',
    UNCERTAIN: 'Needs review',
};

export const emailProviderLabels = { smtp: 'SMTP', graph: 'Microsoft 365' } as const;

export const emailReasonLabels: Record<string, string> = {
    NOTIFICATION_DISABLED: 'Email notification disabled',
    RECIPIENT_INELIGIBLE: 'Ticket or recipient is no longer eligible',
    RECIPIENT_ADDRESS_INVALID: 'Recipient email address is invalid',
    EVENT_UNAVAILABLE: 'Original ticket event is unavailable',
    PROVIDER_NOT_CONFIGURED: 'Check the Email Delivery settings',
    PREPARATION_UNAVAILABLE: 'CompDesk could not prepare the message',
    SMTP_TEMPORARY_REJECTION: 'SMTP temporarily rejected the message',
    SMTP_REJECTED: 'SMTP rejected the message',
    GRAPH_THROTTLED: 'Microsoft 365 rate limited the request',
    GRAPH_CONNECTION_UNAVAILABLE: 'Microsoft 365 connection was unavailable',
    GRAPH_AUTH_UNAVAILABLE: 'Microsoft 365 sign-in was temporarily unavailable',
    GRAPH_REJECTED: 'Microsoft 365 rejected the request',
    AUTHENTICATION: 'The provider rejected authentication',
    TLS_CERTIFICATE: 'TLS or certificate validation failed',
    DNS: 'SMTP host lookup failed',
    NETWORK_ACCESS: 'Outbound connection was blocked',
    CONNECTION_TIMEOUT: 'SMTP connection timed out',
    CONNECTION_FAILED: 'SMTP connection failed',
    OUTCOME_UNKNOWN: 'Provider acceptance could not be confirmed',
};
