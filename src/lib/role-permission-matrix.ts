export const ROLE_PERMISSION_MATRIX = {
    USER: {
        ticketScope: 'own',
        internalNotes: false,
        departmentAdministration: 'none',
        globalSettings: false,
        auditLogs: false,
        permanentTicketDeletion: false,
    },
    AGENT: {
        ticketScope: 'own_or_assigned_departments_or_categories',
        internalNotes: true,
        departmentAdministration: 'none',
        globalSettings: false,
        auditLogs: false,
        permanentTicketDeletion: false,
    },
    ADMIN: {
        ticketScope: 'own_or_administered_or_assigned_departments_or_categories',
        internalNotes: true,
        departmentAdministration: 'administered_departments_or_organizations',
        globalSettings: false,
        auditLogs: false,
        permanentTicketDeletion: false,
    },
    SUPER_ADMIN: {
        ticketScope: 'global',
        internalNotes: true,
        departmentAdministration: 'global',
        globalSettings: true,
        auditLogs: true,
        permanentTicketDeletion: true,
    },
} as const;
