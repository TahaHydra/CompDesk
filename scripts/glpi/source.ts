import { createHash } from 'node:crypto';
import { createConnection, type Connection, type ConnectionOptions, type RowDataPacket } from 'mysql2/promise';

type Value = string | number | Date | null;
export type SourceRow = { id: number; [column: string]: Value | undefined };

// Keep the projection explicit. In particular, never read users' credentials, tokens or MFA data.
const tables = {
    users: 'name firstname realname nickname language is_active is_deleted is_deleted_ldap usertitles_id last_login date_creation date_mod',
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
    // Plugin tables. A sign-in provider's client secret is never read.
    plugin_singlesignon_providers: 'type url_resource_owner_details is_deleted',
    plugin_singlesignon_providers_users: 'plugin_singlesignon_providers_id users_id remote_id',
    plugin_fields_containers: 'name label itemtypes is_active',
    plugin_fields_fields: 'name label type plugin_fields_containers_id mandatory is_active',
} as const;

// `plugin_fields_values` is not a GLPI table. It holds one row per ticket and imported field, read from the plugin's value tables.
export type SourceTable = keyof typeof tables | 'plugin_fields_values';
export type SourceData = Map<SourceTable, SourceRow[]>;
export type SourceSchema = ReadonlyMap<string, ReadonlySet<string>>;
export type FieldTable = { table: string; columns: { name: string; fieldId: number }[] };
// Plugin tables are read only with their option and must then be complete.
const pluginFlags = { entraObjectIds: '--entra-object-ids', ticketFields: '--ticket-fields' } as const;
type PluginOption = keyof typeof pluginFlags;
const plugins: Partial<Record<SourceTable, PluginOption>> = {
    plugin_singlesignon_providers: 'entraObjectIds', plugin_singlesignon_providers_users: 'entraObjectIds',
    plugin_fields_containers: 'ticketFields', plugin_fields_fields: 'ticketFields',
};
const required = new Set<SourceTable>(['users', 'useremails', 'entities', 'itilcategories', 'tickets', 'tickets_users',
    'itilfollowups', 'tickettasks', 'itilsolutions', 'logs', 'documents', 'documents_items']);
const ticketsOnly = new Set<SourceTable>(['itilfollowups', 'itilsolutions', 'logs', 'itils_projects',
    'pendingreasons_items', 'knowbaseitems_items']);
const documentTypes = "'Ticket', 'ITILFollowup', 'TicketTask', 'ITILSolution', 'TicketValidation'";
const progressLabels: Partial<Record<SourceTable, string>> = {
    users: 'users', entities: 'entities', groups: 'groups', tickets: 'tickets', itilfollowups: 'ticket follow-ups',
    tickettasks: 'ticket tasks', itilsolutions: 'ticket solutions', logs: 'ticket change history',
    documents_items: 'attachment links', knowbaseitems: 'knowledge base articles',
    plugin_singlesignon_providers_users: 'sign-in links', plugin_fields_fields: 'custom fields',
};
const quote = (identifier: string) => '`' + identifier + '`';
const pageSize = 1000;

async function select(connection: Connection, sql: string, values: number[] = []): Promise<SourceRow[]> {
    const [rows] = await connection.query<(RowDataPacket & SourceRow)[]>({ sql, timeout: 120_000 }, values);
    return rows;
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>();
function zoneOffset(time: number, zone: string) {
    let format = zoneFormats.get(zone);
    if (!format) {
        format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit',
            day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
        zoneFormats.set(zone, format);
    }
    const part = Object.fromEntries(format.formatToParts(new Date(time)).map(item => [item.type, Number(item.value)]));
    return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - Math.floor(time / 1000) * 1000;
}

// MySQL DATETIME has no zone and mysql2 reads it as UTC, so shift the wall-clock time from the GLPI server zone.
export function wallClockToUtc(value: Date, zone: string) {
    const wall = value.getTime();
    return new Date(wall - zoneOffset(wall - zoneOffset(wall, zone), zone));
}

export function validTimeZone(zone: string) {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: zone });
        return true;
    } catch {
        return false;
    }
}

const references = new Set<SourceTable>(['users', 'useremails', 'usertitles', 'entities', 'itilcategories', 'groups',
    'groups_users', 'knowbaseitems', 'knowbaseitemtranslations', 'knowbaseitemcategories', 'knowbaseitems_knowbaseitemcategories',
    ...Object.keys(plugins) as SourceTable[]]);
const attachmentParents = [
    ['Ticket', 'tickets'], ['ITILFollowup', 'itilfollowups'], ['TicketTask', 'tickettasks'],
    ['ITILSolution', 'itilsolutions'], ['TicketValidation', 'ticketvalidations'],
] as const;

// The Fields plugin names its value tables and columns after GLPI data. A name becomes an SQL
// identifier only when it is plain and present in the schema.
export function fieldSource({ table, columns }: FieldTable, schema: SourceSchema) {
    const names = ['id', 'items_id', 'itemtype', ...columns.map(column => column.name)];
    if (![table, ...names].every(name => /^[a-z0-9_]+$/.test(name)) || !names.every(name => schema.get(table)?.has(name))) {
        throw new Error('A GLPI custom field table or column is not a plain name found in this database.');
    }
    return quote(table);
}

// Value rows whose ticket is gone from GLPI cannot be imported. The preview counts them per table.
async function unmatchedFieldRows(connection: Connection, fields: FieldTable[], schema: SourceSchema) {
    const counts: Record<string, number> = {};
    for (const field of fields) {
        const [row] = await select(connection, 'SELECT COUNT(*) AS total FROM ' + fieldSource(field, schema)
            + " AS stored LEFT JOIN glpi_tickets AS ticket ON ticket.id = stored.items_id WHERE stored.itemtype = 'Ticket' AND ticket.id IS NULL");
        counts[field.table] = Number(row.total);
    }
    return counts;
}

// Re-read the same consistent snapshot after confirmation. Only one ticket page and its history live in memory.
async function* ticketPages(connection: Connection, queries: Map<SourceTable, string>,
    adjust: (label: SourceTable, rows: SourceRow[]) => SourceRow[], fields: FieldTable[], schema: SourceSchema) {
    let after = -1;
    for (;;) {
        const tickets = adjust('tickets', await select(connection, queries.get('tickets') + ' WHERE id > ? ORDER BY id LIMIT 100', [after]));
        if (!tickets.length) return;
        after = tickets[tickets.length - 1].id;
        const range = [tickets[0].id, after];
        const page: SourceData = new Map([['tickets', tickets]]);
        for (const [label, query] of queries) {
            if (references.has(label) || ['tickets', 'documents', 'documents_items'].includes(label)) continue;
            const both = label === 'tickets_tickets';
            const condition = both ? 'tickets_id_1 BETWEEN ? AND ? OR tickets_id_2 BETWEEN ? AND ?'
                : ticketsOnly.has(label) ? "itemtype = 'Ticket' AND items_id BETWEEN ? AND ?" : 'tickets_id BETWEEN ? AND ?';
            page.set(label, adjust(label, await select(connection, query + ' WHERE ' + condition + ' ORDER BY id', both ? [...range, ...range] : range)));
        }
        const values: SourceRow[] = [];
        for (const field of fields) {
            const stored = await select(connection, 'SELECT id, items_id, ' + field.columns.map(column => quote(column.name)).join(', ')
                + ' FROM ' + fieldSource(field, schema) + " WHERE itemtype = 'Ticket' AND items_id BETWEEN ? AND ? ORDER BY id", range);
            for (const row of stored) for (const { name, fieldId } of field.columns) {
                values.push({ id: row.id, items_id: row.items_id, plugin_fields_fields_id: fieldId, value: row[name] });
            }
        }
        if (fields.length) page.set('plugin_fields_values', values);

        const links: SourceRow[] = [];
        async function byIds(table: 'documents_items' | 'documents', filter: string, ids: number[]) {
            const result: SourceRow[] = [];
            for (let i = 0; i < ids.length; i += pageSize) {
                const batch = ids.slice(i, i + pageSize);
                const placeholders = batch.map(() => '?').join(',');
                const rows = await select(connection, queries.get(table) + ' WHERE ' + filter + ' IN (' + placeholders + ') ORDER BY id', batch);
                result.push(...rows);
            }
            return result;
        }
        for (const [type, table] of attachmentParents) {
            const parents = page.get(table) ?? [];
            const matches = await byIds('documents_items', "itemtype = '" + type + "' AND items_id", parents.map(row => row.id));
            for (const match of matches) links.push(match);
        }
        page.set('documents_items', adjust('documents_items', links.sort((a, b) => a.id - b.id)));
        const direct = await select(connection, queries.get('documents') + ' WHERE tickets_id BETWEEN ? AND ? ORDER BY id', range);
        const ids = new Set(links.map(row => Number(row.documents_id)).filter(Number.isSafeInteger));
        for (const row of direct) ids.delete(row.id);
        page.set('documents', adjust('documents', direct.concat(await byIds('documents', 'id', [...ids]))));
        yield page;
    }
}

export async function readGlpi(options: ConnectionOptions, progress: (message: string) => void, sourceTimezone?: string,
    hierarchy?: { enabled: boolean; binding?: string }, withPlugins: Partial<Record<PluginOption, boolean>> = {}) {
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
        // A label without a GLPI UUID is tied to the exact snapshot. New organization imports
        // include parent IDs in that hash. Existing labels keep their original hash format.
        const bindParents = !identity && (hierarchy?.binding?.startsWith('hierarchy:') ?? hierarchy?.enabled);
        const fingerprint = createHash('sha256').update(identity ? `glpi-instance/${identity}` : 'glpi-snapshot/');

        const columns = await select(connection, `SELECT TABLE_NAME as table_name, COLUMN_NAME as column_name, DATA_TYPE as data_type
            FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'glpi\\_%'`);
        const available = new Map<string, Set<string>>();
        const unzoned = new Set<string>();
        for (const column of columns) {
            const name = String(column.table_name);
            if (!available.has(name)) available.set(name, new Set());
            available.get(name)?.add(String(column.column_name));
            if (String(column.data_type).toLowerCase() === 'datetime') unzoned.add(`${name}.${column.column_name}`);
        }
        // DATETIME columns hold GLPI server local time. TIMESTAMP columns are already read as UTC.
        const localColumns = new Map<SourceTable, string[]>();
        const adjust = (label: SourceTable, rows: SourceRow[]) => {
            const fields = sourceTimezone ? localColumns.get(label) : undefined;
            if (fields) for (const row of rows) for (const field of fields) {
                const value = row[field];
                if (value instanceof Date && Number.isFinite(value.getTime())) row[field] = wallClockToUtc(value, sourceTimezone!);
            }
            return rows;
        };

        const queries = new Map<SourceTable, string>();
        const data: SourceData = new Map();
        const warnings: string[] = [];
        if (!identity) warnings.push('GLPI has no installation identifier. Retries must use the exact same database snapshot.');
        for (const [label, projection] of Object.entries(tables) as [SourceTable, string][]) {
            const plugin = plugins[label];
            if (plugin && !withPlugins[plugin]) continue;
            const table = `glpi_${label}`;
            const actual = available.get(table);
            if (!actual?.has('id')) {
                if (plugin) throw new Error(`${pluginFlags[plugin]} requires ${table}. Check that the plugin is installed in this GLPI snapshot and the SELECT grants.`);
                if (required.has(label)) throw new Error(`Required table ${table} is unavailable. Check the GLPI schema and SELECT grants.`);
                warnings.push(`Optional table ${table} is unavailable.`);
                continue;
            }
            const selected = ['id', ...projection.split(' ')];
            const readParents = label === 'entities' && (hierarchy?.enabled || bindParents);
            if (readParents) {
                if (!actual.has('entities_id')) throw new Error('Grouping departments requires glpi_entities.entities_id. Check the GLPI snapshot.');
                selected.push('entities_id');
            }
            const missing = selected.filter(column => !actual.has(column));
            const requiredForPrivacy = ['itemtype', 'items_id', 'tickets_id', 'documents_id', 'is_private'];
            if (label === 'tickets_tickets' && missing.length) {
                warnings.push('Skipped ticket links with an incomplete schema.');
                continue;
            }
            if (missing.length && (plugin || missing.some(column => requiredForPrivacy.includes(column)))) {
                throw new Error(`Cannot safely map ${table}. Missing ${missing.join(', ')}.`);
            }
            if (missing.length) warnings.push(`${table} lacks ${missing.join(', ')}. Missing values use the documented defaults.`);
            const local = selected.filter(column => actual.has(column) && unzoned.has(`${table}.${column}`));
            if (local.length) localColumns.set(label, local);
            const query = 'SELECT ' + selected.map(column => actual.has(column)
                ? quote(column) : 'NULL AS ' + quote(column)).join(', ') + ' FROM ' + quote(table);
            queries.set(label, query);
            // Older installations without a UUID used a full ordered hash. Stream it in its original order.
            if (identity && !references.has(label)) continue;
            // Plugin tables stay out of that hash, so a label keeps its binding with or without their options.
            const hashed = !identity && !plugin;
            if (hashed) fingerprint.update(label + '\n');
            const filter = ticketsOnly.has(label) ? "AND itemtype = 'Ticket'"
                : label === 'documents_items' ? `AND itemtype IN (${documentTypes})` : '';
            const rows: SourceRow[] = [];
            let after = -1;
            for (;;) {
                const batch = await select(connection, query + ' WHERE id > ? ' + filter + ' ORDER BY id LIMIT ' + pageSize, [after]);
                if (hashed) for (const row of batch) {
                    const serialized = readParents && !bindParents ? JSON.stringify(row, selected.slice(0, -1)) : JSON.stringify(row);
                    fingerprint.update(serialized + '\n');
                }
                if (references.has(label)) rows.push(...adjust(label, batch));
                if (batch.length < pageSize) break;
                after = batch[batch.length - 1].id;
            }
            if (references.has(label)) data.set(label, rows);
            if (rows.length && progressLabels[label]) progress(`Loaded ${progressLabels[label]} (${rows.length.toLocaleString()}).`);
        }
        const localTimeColumns = [...localColumns].flatMap(([label, fields]) => fields.map(field => `glpi_${label}.${field}`));
        return { version, data, warnings, fingerprint: (bindParents ? 'hierarchy:' : '') + fingerprint.digest('hex'), localTimeColumns,
            schema: available, unmatchedFieldRows: (fields: FieldTable[]) => unmatchedFieldRows(connection, fields, available),
            pages: (fields: FieldTable[] = []) => ticketPages(connection, queries, adjust, fields, available), close: () => connection.end() };
    } catch (error) {
        await connection.end();
        throw error;
    }
}
