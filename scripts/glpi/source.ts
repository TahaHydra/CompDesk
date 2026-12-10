import { createHash } from 'node:crypto';
import { createConnection, type Connection, type ConnectionOptions, type RowDataPacket } from 'mysql2/promise';

type Value = string | number | Date | null;
export type SourceRow = { id: number; [column: string]: Value | undefined };

// Keep the projection explicit. In particular, never read users' credentials, tokens or MFA data.
const tables = {
    users: 'name firstname realname nickname language is_active is_deleted is_deleted_ldap usertitles_id date_creation date_mod',
    useremails: 'users_id email is_default',
    usertitles: 'name',
    entities: 'name completename date_creation date_mod',
    itilcategories: 'entities_id name completename comment is_helpdeskvisible date_creation date_mod',
    groups: 'name completename comment date_creation date_mod',
    groups_users: 'users_id groups_id',
    tickets: 'entities_id name date date_creation date_mod closedate solvedate takeintoaccountdate users_id_lastupdater users_id_recipient requesttypes_id status content urgency impact priority itilcategories_id type global_validation slas_id_ttr slas_id_tto time_to_resolve time_to_own internal_time_to_resolve internal_time_to_own actiontime waiting_duration is_deleted locations_id externalid tickettemplates_id',
    tickets_users: 'tickets_id users_id type alternative_email',
    groups_tickets: 'tickets_id groups_id type',
    itilfollowups: 'items_id itemtype users_id users_id_editor date date_creation date_mod content is_private requesttypes_id',
    tickettasks: 'tickets_id users_id users_id_editor users_id_tech groups_id_tech taskcategories_id date date_creation date_mod content is_private actiontime begin end state',
    itilsolutions: 'items_id itemtype users_id users_id_editor user_name date_creation date_mod content solutiontype_name date_approval users_id_approval user_name_approval status',
    logs: 'items_id itemtype itemtype_link linked_action user_name date_mod id_search_option old_value new_value old_id new_id',
    ticketvalidations: 'tickets_id users_id users_id_validate itemtype_target items_id_target comment_submission comment_validation status submission_date validation_date',
    ticketsatisfactions: 'tickets_id date_begin date_answered satisfaction satisfaction_scaled_to_5 comment',
    ticketcosts: 'tickets_id name comment begin_date end_date actiontime cost_time cost_fixed cost_material',
    tickets_tickets: 'tickets_id_1 tickets_id_2 link',
    items_tickets: 'tickets_id itemtype items_id',
    problems_tickets: 'tickets_id problems_id link',
    changes_tickets: 'tickets_id changes_id link',
    suppliers_tickets: 'tickets_id suppliers_id type alternative_email',
    itils_projects: 'itemtype items_id projects_id',
    pendingreasons_items: 'itemtype items_id pendingreasons_id followup_frequency followups_before_resolution last_bump_date previous_status',
    knowbaseitems_items: 'itemtype items_id knowbaseitems_id',
    documents: 'name filename filepath mime is_deleted is_blacklisted sha1sum users_id tickets_id date_creation',
    documents_items: 'documents_id itemtype items_id users_id date date_creation',
    knowbaseitems: 'name answer description date_creation date_mod',
    knowbaseitemtranslations: 'knowbaseitems_id language name answer',
    knowbaseitemcategories: 'name completename',
    knowbaseitems_knowbaseitemcategories: 'knowbaseitems_id knowbaseitemcategories_id',
} as const;

export type SourceTable = keyof typeof tables;
export type SourceData = Map<SourceTable, SourceRow[]>;
const required = new Set<SourceTable>(['users', 'useremails', 'entities', 'itilcategories', 'tickets', 'tickets_users',
    'itilfollowups', 'tickettasks', 'itilsolutions', 'logs', 'documents', 'documents_items']);
const ticketsOnly = new Set<SourceTable>(['itilfollowups', 'itilsolutions', 'logs', 'itils_projects',
    'pendingreasons_items', 'knowbaseitems_items']);
const documentTypes = "'Ticket', 'ITILFollowup', 'TicketTask', 'ITILSolution', 'TicketValidation'";
const progressLabels: Partial<Record<SourceTable, string>> = {
    users: 'users', entities: 'entities', groups: 'groups', tickets: 'tickets', itilfollowups: 'ticket follow-ups',
    tickettasks: 'ticket tasks', itilsolutions: 'ticket solutions', logs: 'ticket change history',
    documents_items: 'attachment links', knowbaseitems: 'knowledge base articles',
};
const quote = (identifier: string) => '`' + identifier + '`';
const pageSize = 1000;

async function select(connection: Connection, sql: string, values: number[] = []): Promise<SourceRow[]> {
    const [rows] = await connection.query<(RowDataPacket & SourceRow)[]>({ sql, timeout: 120_000 }, values);
    return rows;
}

export async function readGlpi(options: ConnectionOptions, progress: (message: string) => void) {
    const connection = await createConnection({ ...options, multipleStatements: false, timezone: 'Z',
        charset: 'utf8mb4', connectTimeout: 10_000 });
    try {
        await connection.query("SET time_zone = '+00:00'");
        await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
        const [config] = await select(connection,
            "SELECT value AS version FROM glpi_configs WHERE context = 'core' AND name IN ('dbversion', 'version') ORDER BY name LIMIT 1");
        const version = String(config?.version ?? '').trim();
        if (!/^11\.\d+\.\d+(?:@[0-9a-f]+)?$/i.test(version)) {
            throw new Error('The source must be a GLPI 11 database. Finish any GLPI database upgrades before exporting.');
        }
        const [instance] = await select(connection,
            "SELECT value AS identifier FROM glpi_configs WHERE context = 'core' AND name = 'instance_uuid' LIMIT 1");
        const identity = typeof instance?.identifier === 'string' ? instance.identifier.trim() : '';
        const fingerprint = createHash('sha256').update(identity ? `glpi-instance/${identity}` : 'glpi-snapshot/');

        const columns = await select(connection, `SELECT TABLE_NAME as table_name, COLUMN_NAME as column_name
            FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'glpi\\_%'`);
        const available = new Map<string, Set<string>>();
        for (const column of columns) {
            const name = String(column.table_name);
            if (!available.has(name)) available.set(name, new Set());
            available.get(name)?.add(String(column.column_name));
        }

        const data: SourceData = new Map();
        const warnings: string[] = [];
        if (!identity) warnings.push('GLPI has no installation identifier. Retries must use the exact same database snapshot.');
        for (const [label, projection] of Object.entries(tables) as [SourceTable, string][]) {
            const table = `glpi_${label}`;
            const actual = available.get(table);
            if (!actual?.has('id')) {
                if (required.has(label)) throw new Error(`Required table ${table} is unavailable. Check the GLPI schema and SELECT grants.`);
                warnings.push(`Optional table ${table} is unavailable.`);
                continue;
            }
            const selected = ['id', ...projection.split(' ')];
            const missing = selected.filter(column => !actual.has(column));
            const requiredForPrivacy = ['itemtype', 'items_id', 'tickets_id', 'documents_id', 'is_private'];
            if (missing.some(column => requiredForPrivacy.includes(column))) {
                throw new Error(`Cannot safely map ${table}. Missing ${missing.join(', ')}.`);
            }
            if (missing.length) warnings.push(`${table} lacks ${missing.join(', ')}. Missing values use the documented defaults.`);
            const filter = ticketsOnly.has(label) ? "AND itemtype = 'Ticket'"
                : label === 'documents_items' ? `AND itemtype IN (${documentTypes})` : '';
            const rows: SourceRow[] = [];
            let after = -1;
            for (;;) {
                const batch = await select(connection, `SELECT ${selected.map(column => actual.has(column)
                    ? quote(column) : `NULL AS ${quote(column)}`).join(', ')}
                    FROM ${quote(table)} WHERE id > ? ${filter} ORDER BY id LIMIT ${pageSize}`, [after]);
                rows.push(...batch);
                if (batch.length < pageSize) break;
                after = batch[batch.length - 1].id;
            }
            data.set(label, rows);
            if (!identity) {
                fingerprint.update(`${label}\n`);
                for (const row of rows) fingerprint.update(`${JSON.stringify(row)}\n`);
            }
            if (rows.length && progressLabels[label]) progress(`Loaded ${progressLabels[label]} (${rows.length.toLocaleString()}).`);
        }
        await connection.rollback();
        return { version, data, warnings, fingerprint: fingerprint.digest('hex') };
    } finally {
        await connection.end();
    }
}
