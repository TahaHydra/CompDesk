import { createRequire } from 'node:module';
import type { Prisma, TicketStatus, Priority, Severity, TimelineEventType } from '@prisma/client';
import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import type { FieldTable, SourceData, SourceRow, SourceSchema, SourceTable } from './source';

const require = createRequire(import.meta.url);
const { convert } = require('html-to-text') as { convert: (html: string, options: object) => string };
const namespace = '97683b3d-cacf-4da7-a0c3-83a3ddd63c01';
const epoch = new Date(0);
const emailSchema = z.email().max(254);
const statuses: Record<number, TicketStatus> = { 1: 'NEW', 2: 'OPEN', 3: 'OPEN', 4: 'PENDING_USER', 5: 'RESOLVED', 6: 'CLOSED' };
const priorities: Record<number, Priority> = { 1: 'LOW', 2: 'LOW', 3: 'NORMAL', 4: 'HIGH', 5: 'URGENT', 6: 'URGENT' };
const severities: Record<number, Severity> = { 1: 'S4', 2: 'S4', 3: 'S3', 4: 'S2', 5: 'S1', 6: 'S1' };
const text = (value: unknown) => typeof value === 'string' ? value.replaceAll('\0', '').trim() : '';
const number = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) ? value : 0;
const date = (...values: unknown[]): Date | undefined => values.find(
    (value): value is Date => value instanceof Date && Number.isFinite(value.getTime()),
);

const htmlTag = /<(?:\/?[a-z][a-z0-9:-]*(?:\s[^<>]*)?\/?>|!--)/i;
const textOptions = {
    wordwrap: false,
    limits: { maxInputLength: Infinity },
    selectors: [
        { selector: 'a', options: { ignoreHref: true } },
        { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false } },
        ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(selector => ({ selector, options: { uppercase: false } })),
        ...['img', 'script', 'style', 'iframe', 'object', 'template'].map(selector => ({ selector, format: 'skip' })),
    ],
};

// A name or title is plain text, never markup. GLPI 10 stored its <, > and & as entities, and older rows hold others.
// Each complete entity is decoded once, so an entity a person typed on purpose stays as typed.
export function nameText(value: unknown) {
    return text(value).replace(/&(?:#\d{2,7}|#x[0-9a-f]{2,6}|[a-z][a-z0-9]{1,31});/gi, entity => convert(entity, textOptions) || entity)
        .replace(/\u00a0/g, ' ').trim();
}

// Rich text. GLPI 11 stores the markup itself. GLPI 10 stored it with <, > and & as &#60;, &#62; and &#38;, and
// earlier versions with < and > as &lt; and &gt;. Only a value without real tags can carry such a layer, and it is
// undone exactly once: a tag that a person typed as visible text is escaped a second time and stays visible.
export function plain(value: unknown): string {
    let html = text(value);
    if (!/[<&]/.test(html)) return html.replace(/\r\n?/g, '\n');
    if (!htmlTag.test(html)) {
        if (/&#(?:60|62|38);/.test(html)) html = html.replace(/&#(60|62|38);/g, (_, code) => String.fromCharCode(Number(code)));
        else if (/&lt;(?:\/?[a-z][a-z0-9:-]*(?:\s[^<>&]*)?\/?&gt;|!--)/i.test(html)) html = html.replace(/&(lt|gt);/g, (_, name) => name === 'lt' ? '<' : '>');
        // Without markup every < is text and every line break counts, as GLPI shows it.
        if (!htmlTag.test(html)) html = html.replace(/</g, '&lt;').replace(/\r\n?|\n/g, '<br>');
    }
    // An & that does not start a complete entity is text: "?id=5&notify=1" must not become "¬ify=1".
    html = html.replace(/&(?!(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});)/gi, '&amp;');
    return convert(html, textOptions).replace(/\u00a0/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trimEnd();
}

// A heading only where the reader would otherwise not know what the entry is. Solutions and approvals are internal notes.
const headed = (heading: string, content: unknown) => [heading, plain(content)].filter(Boolean).join('\n');
const oneLine = (value: unknown) => fit(nameText(value === null || value === undefined ? '' : String(value)).replace(/\s+/g, ' '), 200);

function by(rows: SourceRow[], key: string): Map<number, SourceRow[]> {
    const result = new Map<number, SourceRow[]>();
    for (const row of rows) {
        const index = number(row[key]);
        const bucket = result.get(index);
        if (bucket) bucket.push(row);
        else result.set(index, [row]);
    }
    return result;
}

function metadata(row: SourceRow, extra: Prisma.InputJsonObject = {}): Prisma.InputJsonObject {
    const fields = Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
        if (key === 'content' || key.startsWith('comment') || value === undefined) return [];
        return [[key, value instanceof Date ? date(value)?.toISOString() ?? null
            : typeof value === 'string' ? text(value) : value]];
    }));
    return { ...fields, ...extra };
}

// Requesters can read every event except internal notes. Those keep only the source reference and statistics flags.
const publicTables: Record<string, SourceTable> = { created: 'tickets', 'follow-up': 'itilfollowups', task: 'tickettasks' };
function publicMetadata(kind: string, row: SourceRow, extra: Prisma.InputJsonObject = {}): Prisma.InputJsonObject {
    return { table: `glpi_${publicTables[kind] ?? kind}`, id: row.id, ...extra };
}

const activeUser = (person: SourceRow) => person.is_active === 1 && person.is_deleted !== 1 && person.is_deleted_ldap !== 1;
const lastSeen = (person: SourceRow) => Math.max(date(person.last_login)?.getTime() ?? 0, date(person.date_mod)?.getTime() ?? 0);
// When GLPI users share an email, active accounts choose first, then the most recently used, then the oldest ID.
const emailPriority = (a: SourceRow, b: SourceRow) => Number(activeUser(b)) - Number(activeUser(a))
    || lastSeen(b) - lastSeen(a) || a.id - b.id;

export type GlpiDocument = {
    id: string;
    sourceId: number;
    relativePath: string;
    filename: string;
    mime: string;
    sha1: string;
    isInternal: boolean;
    isUnavailable: boolean;
    uploaderId: string;
    createdAt: Date;
};

const relatedTables = {
    groups_tickets: 'Group participants',
    ticketcosts: 'Costs',
    ticketsatisfactions: 'Satisfaction surveys',
    items_tickets: 'Linked items',
    problems_tickets: 'Linked problems',
    changes_tickets: 'Linked changes',
    suppliers_tickets: 'Supplier participants',
    itils_projects: 'Linked projects',
    pendingreasons_items: 'Pending reasons',
    knowbaseitems_items: 'Linked knowledge articles',
} as const;
// The longest note or reply CompDesk accepts (createCommentSchema in src/lib/validations.ts).
const noteLimit = 10_000;
const stamp = (value: unknown) => date(value)?.toISOString().slice(0, 16).replace('T', ' ') ?? 'no date';

export function migrationId(source: string, type: string, id: string | number) {
    return uuid(`${source}/${type}/${id}`, namespace);
}

// The GLPI ticket number follows this prefix. Plain keys drop the GLPI- part and rely on the label alone.
export const ticketKeyPrefix = (source: string, plain = false) => `${plain ? '' : 'GLPI-'}${source.toUpperCase()}-`;

// CompDesk numbers its own tickets TCK-<year>-<count>. A plain key under such a label could pass for one or equal one.
export const nativeKeyPrefix = 'TCK';
export const nativeKeyLabel = (source: string) => new RegExp(`^${nativeKeyPrefix}(-[0-9]+)?$`, 'i').test(source);

// Match the administration editors' 100-character limit. A name keeps its start. A path keeps its end, which names the record itself.
function fit(value: string, limit: number, path = false) {
    if (value.length <= limit) return value;
    return path ? '…' + value.slice(1 - limit).replace(/^[\uDC00-\uDFFF]/, '') : value.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

// The database compares names exactly. Comparing without case or Unicode variants also keeps look-alikes apart.
const nameKey = (name: string) => name.normalize('NFKC').toLowerCase();

function repeatedNames(names: Iterable<string>) {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const name of names) {
        const key = nameKey(name);
        if (seen.has(key)) repeated.add(key);
        seen.add(key);
    }
    return repeated;
}

// Names by record ID, as CompDesk has them or as this run gives them, and the record that holds each name.
type NameScope = { existing: ReadonlyMap<string, string>; names: Map<string, string>; holders: Map<string, string> };
const nameScope = (existing: ReadonlyMap<string, string> = new Map()): NameScope => ({
    existing, names: new Map(existing), holders: new Map([...existing].map(([id, name]) => [nameKey(name), id])),
});
export type ExistingNames = {
    departments: ReadonlyMap<string, string>;
    organizations: ReadonlyMap<string, string>;
    // Category names are unique within their department.
    categories: ReadonlyMap<string, ReadonlyMap<string, string>>;
};

// Entity 0 owns its own tickets. Each immediate child of 0 starts an independent branch.
// Resolve by ID, never by splitting display names. Cache ancestors and stop at broken paths.
function entityBranches(entities: ReadonlyMap<number, SourceRow>) {
    const roots = new Map<number, number | null>();
    for (const entity of entities.keys()) {
        const path = new Set<number>();
        let current = entity;
        let root: number | null = null;
        while (!path.has(current)) {
            if (roots.has(current)) {
                root = roots.get(current)!;
                break;
            }
            path.add(current);
            const parent = entities.get(current)?.entities_id;
            if (current === 0 || parent === 0) {
                root = current;
                break;
            }
            if (typeof parent !== 'number' || !Number.isSafeInteger(parent) || parent < 0) break;
            current = parent;
        }
        for (const id of path) roots.set(id, root);
    }
    return roots;
}

const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const entraIssues = {
    'several-object-ids': 'Users with several Microsoft object IDs (none set)',
    'shared-object-id': 'Users sharing a Microsoft object ID (none set)',
    'used-in-compdesk': 'Users whose Microsoft object ID already belongs to a CompDesk account (not set)',
    // The person already has a CompDesk account, so the new record is a disabled duplicate: giving it the ID
    // would make that person's Microsoft sign-in land on the duplicate and be refused as deactivated.
    'email-in-compdesk': 'Users whose email already belongs to a CompDesk account (object ID not set)',
} as const;

// A deleted provider, or one that only resembles Microsoft, proves nothing about a user's Entra identity.
// The plugin's Azure type reads Microsoft Graph unless the provider names another URL.
function microsoftProvider(provider: SourceRow) {
    const details = text(provider.url_resource_owner_details);
    if (provider.is_deleted !== 0) return false;
    if (!details) return provider.type === 'azure';
    try {
        const url = new URL(details);
        return url.protocol === 'https:' && url.host === 'graph.microsoft.com';
    } catch {
        return false;
    }
}

type FieldType = 'TEXT' | 'TEXTAREA' | 'CHECKBOX' | 'DATE';
const fieldTypes = new Map<string, FieldType>([
    ['text', 'TEXT'], ['number', 'TEXT'], ['url', 'TEXT'], ['textarea', 'TEXTAREA'], ['yesno', 'CHECKBOX'], ['date', 'DATE'],
]);
export type TicketFormField = { id: string; fieldKey: string; label: string; type: FieldType; required: boolean; sortOrder: number };

function ticketContainer(container: SourceRow) {
    try {
        const itemtypes: unknown = JSON.parse(text(container.itemtypes));
        return Array.isArray(itemtypes) && itemtypes.includes('Ticket');
    } catch {
        return false;
    }
}

// Fields plugin: every container of ticket fields has its own value table with one column per field.
// Those names come from GLPI data, so a field is imported only when they are plain and present in the schema.
export function planTicketFields(data: SourceData, source: string, schema: SourceSchema) {
    const containers = new Map((data.get('plugin_fields_containers') ?? []).map(row => [row.id, row]));
    const fields: Array<{ sourceFieldId: number; container: string; data: TicketFormField }> = [];
    const notImported: Array<{ sourceFieldId: number; container: string; label: string; type: string;
        reason: 'unsupported-type' | 'inactive' | 'invalid-name' | 'missing-column' }> = [];
    const tables = new Map<string, FieldTable>();
    const ordered = [...data.get('plugin_fields_fields') ?? []].sort((a, b) =>
        number(a.plugin_fields_containers_id) - number(b.plugin_fields_containers_id) || a.id - b.id);
    for (const row of ordered) {
        const container = containers.get(number(row.plugin_fields_containers_id));
        if (!container || !ticketContainer(container)) continue;
        const name = text(row.name);
        const table = `glpi_plugin_fields_ticket${text(container.name)}s`;
        const type = fieldTypes.get(text(row.type));
        const reason = container.is_active !== 1 || row.is_active !== 1 ? 'inactive'
            : ![name, table].every(value => /^[a-z0-9_]+$/.test(value)) ? 'invalid-name'
            : !['id', 'items_id', 'itemtype', name].every(column => schema.get(table)?.has(column)) ? 'missing-column' : null;
        // Match the form editor's 100-character limit.
        const label = (nameText(row.label) || name).slice(0, 100).replace(/[\uD800-\uDBFF]$/, '');
        const entry = { sourceFieldId: row.id, container: nameText(container.label) || text(container.name) };
        if (!type || reason) {
            notImported.push({ ...entry, label, type: text(row.type), reason: type && reason ? reason : 'unsupported-type' });
            continue;
        }
        const columns = tables.get(table)?.columns ?? [];
        tables.set(table, { table, columns: [...columns, { name, fieldId: row.id }] });
        // The GLPI ID keeps keys unique across containers and clear of the built-in keys.
        // A required CompDesk checkbox must be ticked, while a mandatory GLPI yes/no only needs an answer.
        fields.push({ ...entry, data: {
            id: migrationId(source, 'form-field', row.id), fieldKey: `glpi_${row.id}_${name}`.slice(0, 64), label, type,
            required: row.mandatory === 1 && type !== 'CHECKBOX', sortOrder: (fields.length + 1) * 10,
        } });
    }
    return { id: migrationId(source, 'ticket-form', 'fields'), name: 'Imported ticket form', fields, notImported, tables: [...tables.values()] };
}
export type TicketFieldPlan = ReturnType<typeof planTicketFields>;

function fieldValue(type: TicketFormField['type'], value: unknown) {
    if (type === 'CHECKBOX') return value === 1 || value === '1' ? true : value === 0 || value === '0' ? false : undefined;
    if (type === 'DATE') return date(value)?.toISOString().slice(0, 10);
    return (typeof value === 'number' ? String(value) : nameText(value)) || undefined;
}

export type MapperOptions = {
    ticketFields?: TicketFieldPlan;
    // CompDesk accounts by the Microsoft Entra object ID they hold. Supplying it carries the IDs over.
    heldObjectIds?: ReadonlyMap<string, string>;
    plainTicketKeys?: boolean;
    technicalHistory?: boolean;
    existingNames?: ExistingNames;
};

export type EntityLink = {
    entityId: number;
    path: string;
    departmentId: string;
    departmentName: string;
    topLevelEntityId: number | null;
    organizationId: string | null;
    organizationName: string | null;
    issue: 'missing-entity' | 'invalid-hierarchy' | null;
};

export function createMigrationMapper(data: SourceData, source: string, destinationEmails: ReadonlyMap<string, string>, entityOrganizations = false,
    options: MapperOptions = {}) {
    const rows = (table: SourceTable) => data.get(table) ?? [];
    const id = (type: string, key: number | string) => migrationId(source, type, key);
    // The title makes a readable address; the end of the record's ID keeps two equal titles apart.
    const slug = (title: string, recordId: string) => [
        title.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60).replace(/^-+|-+$/g, ''),
        recordId.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase(),
    ].filter(Boolean).join('-');
    const ticketKey = (key: number) => ticketKeyPrefix(source, options.plainTicketKeys) + key;
    const named = (row: SourceRow | undefined, defaultName: string) => nameText(row?.completename) || nameText(row?.name) || defaultName;
    const indexed = (table: SourceTable) => new Map(rows(table).map(row => [row.id, row]));
    const counts: Record<string, number> = {};
    const importedAt = new Date();
    let preview = true;
    const warn = (label: string) => { if (preview) counts[label] = (counts[label] ?? 0) + 1; };
    const people = indexed('users');
    const emails = by(rows('useremails'), 'users_id');
    const jobTitles = indexed('usertitles');
    const users = new Map<string, Prisma.UserCreateManyInput>();
    const occupiedEmails = new Map(destinationEmails);
    const identities: Array<{ compDeskUserId: string; needsEmailReview: boolean } & (
        { sourceUserId: number; hadActiveSourceAccount: boolean } | { sourceTicketActorId: number }
    )> = [];
    // An object ID decides who can sign in as whom. Only links of a provider that is clearly Microsoft
    // count, and an ID that is ambiguous or already used in CompDesk goes to nobody.
    const objectIds = new Map<number, Set<string>>();
    const objectIdOwners = new Map<string, Set<number>>();
    const entraReview: Array<{ sourceUserId: number; compDeskUserId: string; issue: keyof typeof entraIssues; objectIds: string[];
        heldByCompDeskUserId?: string }> = [];
    if (options.heldObjectIds) {
        const microsoft = new Set(rows('plugin_singlesignon_providers').filter(microsoftProvider).map(row => row.id));
        for (const link of rows('plugin_singlesignon_providers_users')) {
            const objectId = String(link.remote_id).toLowerCase();
            const owner = number(link.users_id);
            if (!microsoft.has(number(link.plugin_singlesignon_providers_id))) warn('Sign-in links of other providers ignored');
            else if (!guid.test(objectId)) warn('Microsoft sign-in links without a valid object ID');
            else {
                // The link of a missing user still counts as a second owner of its ID.
                if (!people.has(owner)) warn('Microsoft sign-in links of unknown GLPI users');
                objectIds.set(owner, (objectIds.get(owner) ?? new Set()).add(objectId));
                objectIdOwners.set(objectId, (objectIdOwners.get(objectId) ?? new Set()).add(owner));
            }
        }
    }
    function assignedObjectId(person: SourceRow, userId: string, existingAccount: boolean) {
        const [linked, ...others] = objectIds.get(person.id) ?? [];
        const holder = linked && options.heldObjectIds?.get(linked);
        const issue = others.length ? 'several-object-ids' : linked && objectIdOwners.get(linked)!.size > 1 ? 'shared-object-id'
            : holder && holder !== userId ? 'used-in-compdesk' : linked && existingAccount ? 'email-in-compdesk' : null;
        if (!linked || !issue) return linked;
        warn(entraIssues[issue]);
        entraReview.push({ sourceUserId: person.id, compDeskUserId: userId, issue, objectIds: [linked, ...others],
            ...(issue === 'used-in-compdesk' && { heldByCompDeskUserId: holder }) });
        return undefined;
    }

    function user(key: number | string, label?: string, external?: { actorId: number; email: string }) {
        const userId = id('user', key);
        if (users.has(userId)) return userId;
        const person = typeof key === 'number' ? people.get(key) : undefined;
        const preferred = typeof key === 'number' ? [...(emails.get(key) ?? [])] : [];
        preferred.sort((a, b) => number(b.is_default) - number(a.is_default) || a.id - b.id);
        const addresses = (external ? [external.email] : preferred.map(row => text(row.email).toLowerCase()))
            .filter(value => emailSchema.safeParse(value).success);
        const usableAddress = addresses.find(address => !occupiedEmails.has(address) || occupiedEmails.get(address) === userId);
        if (!usableAddress && person) warn(addresses.length ? 'Users with a duplicate or already used email' : 'Users without a valid email');
        if (!person && typeof key === 'number') warn('Missing GLPI users represented by history accounts');
        if (person) {
            const active = activeUser(person);
            identities.push({ sourceUserId: person.id, compDeskUserId: userId, hadActiveSourceAccount: active, needsEmailReview: !usableAddress });
            if (!active) warn('Inactive or deleted GLPI users retained for history');
        }
        if (external) {
            identities.push({ sourceTicketActorId: external.actorId, compDeskUserId: userId, needsEmailReview: !usableAddress });
            warn(usableAddress ? 'Email-only participants given disabled accounts' : 'Email-only participants with missing or conflicting addresses');
        }
        const originalName = [nameText(person?.firstname), nameText(person?.realname)].filter(Boolean).join(' ');
        const email = usableAddress ?? `${userId}@glpi-migration.invalid`;
        occupiedEmails.set(email, userId);
        const createdAt = date(person?.date_creation, person?.date_mod) ?? epoch;
        const language = text(person?.language).toLowerCase().split(/[-_]/)[0];
        const existingAccount = addresses.some(address => destinationEmails.has(address) && destinationEmails.get(address) !== userId);
        const entraObjectId = person && assignedObjectId(person, userId, existingAccount);
        users.set(userId, {
            id: userId, email, name: originalName || nameText(person?.name) || nameText(person?.nickname) || label || `GLPI user #${key}`,
            jobTitle: nameText(jobTitles.get(number(person?.usertitles_id))?.name) || null, ...(entraObjectId ? { entraObjectId } : {}),
            ...(language === 'fr' || language === 'en' ? { preferredLanguage: language, languageChosenAt: importedAt } : {}),
            role: 'USER', isActive: false, createdAt, updatedAt: date(person?.date_mod) ?? createdAt,
        });
        return userId;
    }

    for (const person of [...people.values()].sort(emailPriority)) user(person.id);
    const historyUser = () => user('history', 'Imported history');
    const actor = (key: unknown) => number(key) > 0 ? user(number(key)) : historyUser();
    const entities = indexed('entities');
    const categoryRows = indexed('itilcategories');
    const groupRows = indexed('groups');
    const groups = rows('groups').map(row => ({
        id: id('group', row.id), name: named(row, `GLPI group #${row.id}`), description: plain(row.comment) || null,
        createdAt: date(row.date_creation) ?? epoch, updatedAt: date(row.date_mod, row.date_creation) ?? epoch,
    }));
    const groupMembers = rows('groups_users').flatMap(row => {
        if (!groupRows.has(number(row.groups_id)) || !number(row.users_id)) {
            warn('Group membership rows with missing references');
            return [];
        }
        return [{ id: id('group-member', row.id), groupId: id('group', number(row.groups_id)), userId: actor(row.users_id) }];
    });

    const queues = new Map<number, Prisma.QueueCreateManyInput>();
    const branches = entityOrganizations ? entityBranches(entities) : undefined;
    const entityLinks: EntityLink[] = [];
    const categories = new Map<string, Prisma.CategoryCreateManyInput>();
    const categoryNames = new Map<string, NameScope>();
    const renamed: Array<{ kind: 'department' | 'organization' | 'category'; sourceId: number; compDeskId: string; glpiName: string; name: string;
        reason: 'repeated-in-glpi' | 'used-in-compdesk' | 'too-long' }> = [];
    // A record that exists keeps its name. A new one takes the first candidate that no other record holds.
    // The numbered ending always finds a free name, so a unique constraint never stops the import.
    function assign(scope: NameScope, kind: typeof renamed[number]['kind'], sourceId: number, owner: string, glpiName: string, candidates: string[],
        numbered: (suffix: string) => string) {
        const current = scope.names.get(owner);
        if (current !== undefined) return current;
        const free = (candidate: string) => (scope.holders.get(nameKey(candidate)) ?? owner) === owner;
        let name = candidates.find(free);
        for (let attempt = 1; name === undefined; attempt++) {
            const candidate = numbered(` (#${sourceId}${attempt > 1 ? `-${attempt}` : ''})`);
            if (free(candidate)) name = candidate;
        }
        const holder = scope.holders.get(nameKey(glpiName));
        if (name !== glpiName) {
            renamed.push({ kind, sourceId, compDeskId: owner, glpiName, name,
                reason: glpiName.length > 100 ? 'too-long' : holder && scope.existing.has(holder) ? 'used-in-compdesk' : 'repeated-in-glpi' });
        }
        scope.names.set(owner, name);
        scope.holders.set(nameKey(name), owner);
        return name;
    }
    // An entity keeps its own GLPI name. When several entities share it, each takes its full GLPI path instead.
    const ownName = (entity: number) => nameText(entities.get(entity)?.name) || named(entities.get(entity), entity ? `Entity #${entity}` : 'Root');
    const departmentNames = nameScope(options.existingNames?.departments);
    const organizationNames = nameScope(options.existingNames?.organizations);
    const sharedDepartmentNames = repeatedNames([...entities.keys()].map(ownName));
    const sharedOrganizationNames = repeatedNames([...new Set(branches?.values())].flatMap(top => top === null ? [] : [ownName(top)]));
    function entityName(scope: NameScope, kind: 'department' | 'organization', entity: number, owner: string, shared: ReadonlySet<string>) {
        const own = ownName(entity);
        const path = named(entities.get(entity), own);
        const candidates = [...(shared.has(nameKey(own)) ? [] : [fit(own, 100)]), ...(path === own ? [] : [fit(path, 100, true)])];
        return assign(scope, kind, entity, owner, own, candidates, suffix => fit(own, 100 - suffix.length) + suffix);
    }
    function queue(entity: number) {
        const queueId = id('department', entity);
        if (!queues.has(entity)) {
            const info = entities.get(entity);
            if (!info) warn('Missing GLPI entities represented by private departments');
            const path = named(info, entity ? `Entity #${entity}` : 'Root');
            const name = entityName(departmentNames, 'department', entity, queueId, sharedDepartmentNames);
            if (branches) {
                const top = branches.get(entity) ?? null;
                entityLinks.push({
                    entityId: entity, path, departmentId: queueId, departmentName: name, topLevelEntityId: top,
                    organizationId: top === null ? null : id('organization', top),
                    organizationName: top === null ? null : entityName(organizationNames, 'organization', top, id('organization', top), sharedOrganizationNames),
                    issue: !info ? 'missing-entity' : top === null ? 'invalid-hierarchy' : null,
                });
            }
            queues.set(entity, { id: queueId, name,
                isPublic: false, autoAssign: false, createdAt: date(info?.date_creation) ?? epoch,
                updatedAt: date(info?.date_mod, info?.date_creation) ?? epoch });
        }
        return queueId;
    }
    for (const entity of entities.keys()) queue(entity);

    function category(entity: number, key: number) {
        if (!key) return null;
        const categoryId = id('category', `${entity}/${key}`);
        if (!categories.has(categoryId)) {
            const row = categoryRows.get(key);
            if (!row) warn('Missing GLPI categories represented by placeholder categories');
            const queueId = queue(entity);
            let scope = categoryNames.get(queueId);
            if (!scope) categoryNames.set(queueId, scope = nameScope(options.existingNames?.categories.get(queueId)));
            // GLPI shows a category by its path, which is kept. A category without a name is told apart by its ID.
            const label = named(row, 'Imported category');
            const path = named(row, `${label} (#${key})`);
            const name = assign(scope, 'category', key, categoryId, path, [fit(path, 100, true)], suffix => fit(label, 100 - suffix.length, true) + suffix);
            categories.set(categoryId, { id: categoryId, queueId, name, description: plain(row?.comment) || null,
                isActive: row?.is_helpdeskvisible === 1,
                createdAt: date(row?.date_creation) ?? epoch, updatedAt: date(row?.date_mod, row?.date_creation) ?? epoch });
        }
        return categoryId;
    }
    for (const row of categoryRows.values()) category(number(row.entities_id), row.id);

    const ticketFields = new Map(options.ticketFields?.fields.map(field => [field.sourceFieldId, field.data]));
    const fieldValueCounts: Record<string, number> = {};
    let ticketKeyExample: string | null = null;
    const technicalRecords: Record<string, number> = {};
    let truncatedNotes = 0;
    const technical = (label: string, records: number) => { if (preview && records) technicalRecords[label] = (technicalRecords[label] ?? 0) + records; };
    function mapTickets(batch: SourceData) {
        const rows = (table: SourceTable) => batch.get(table) ?? [];
        const participants = by(rows('tickets_users'), 'tickets_id');
        const storedFields = by(rows('plugin_fields_values'), 'items_id');
        const followups = by(rows('itilfollowups'), 'items_id');
        const tasks = by(rows('tickettasks'), 'tickets_id');
        const solutions = by(rows('itilsolutions'), 'items_id');
        const logs = by(rows('logs'), 'items_id');
        const validations = by(rows('ticketvalidations'), 'tickets_id');
        const linksFrom = by(rows('tickets_tickets'), 'tickets_id_1');
        const linksTo = by(rows('tickets_tickets'), 'tickets_id_2');
        const relations = (Object.entries(relatedTables) as [keyof typeof relatedTables, string][]).map(([table, label]) => ({
            label, entries: by(rows(table), ['itils_projects', 'pendingreasons_items', 'knowbaseitems_items'].includes(table)
                ? 'items_id' : 'tickets_id'),
        }));
        const documents = new Map(rows('documents').map(row => [row.id, row]));
        const directDocuments = by(rows('documents').filter(row => number(row.tickets_id) > 0), 'tickets_id');
        const documentLinks = new Map<string, SourceRow[]>();
        for (const row of rows('documents_items')) {
            const key = `${text(row.itemtype)}/${number(row.items_id)}`;
            const bucket = documentLinks.get(key);
            if (bucket) bucket.push(row);
            else documentLinks.set(key, [row]);
        }

        return rows('tickets').map(row => {
            const sourceId = row.id;
            const ticketId = id('ticket', sourceId);
            ticketKeyExample ??= ticketKey(sourceId);
            const createdAt = date(row.date, row.date_creation, row.date_mod) ?? epoch;
            if (entityOrganizations && (typeof row.entities_id !== 'number' || !Number.isSafeInteger(row.entities_id) || row.entities_id < 0)) {
                throw new Error(`GLPI ticket #${sourceId} has no valid entity ID. Check glpi_tickets.entities_id before importing organizations.`);
            }
            const entity = number(row.entities_id);
            const title = nameText(row.name) || `GLPI ticket #${sourceId}`;
            const timeline: Prisma.TimelineEventCreateManyInput[] = [];
            const attachments = new Map<number, GlpiDocument>();
            const ticketUsers = participants.get(sourceId) ?? [];
            const seenActors = (type: number) => ticketUsers.filter(entry => number(entry.type) === type).sort(
                (a, b) => Number(number(b.users_id) > 0) - Number(number(a.users_id) > 0),
            ).flatMap(entry => {
                if (number(entry.users_id) > 0) return [actor(entry.users_id)];
                const rawEmail = text(entry.alternative_email).toLowerCase();
                if ((type !== 1 && type !== 3) || !rawEmail) return [];
                const email = emailSchema.safeParse(rawEmail).success ? rawEmail : '';
                return [user(`external/${email || entry.id}`, `GLPI email participant #${entry.id}`, { actorId: entry.id, email })];
            });
            const requesters = [...new Set(seenActors(1))];
            const requesterId = requesters[0] ?? historyUser();
            if (!requesters.length) warn('Tickets without a requester assigned to the history account');
            if (requesters.length > 1) warn('Tickets with additional requesters recorded as watchers');
            if (createdAt === epoch) warn('Tickets without a source timestamp (recorded as 1970-01-01 UTC)');
            if (!nameText(row.name)) warn('Tickets with generated titles');
            if (!statuses[number(row.status)] && !row.is_deleted) warn('Tickets with unknown status (set to New)');
            if (!priorities[number(row.priority)]) warn('Tickets without a recognized priority (set to Normal)');

            function event(kind: string, value: SourceRow, type: TimelineEventType, content: string, authorId: string,
                timestamp: Date | undefined, extra?: Prisma.InputJsonObject) {
                timeline.push({
                    id: id('event', `${sourceId}/${kind}/${value.id}`), ticketId, userId: authorId, type, content,
                    createdAt: timestamp ?? createdAt, metadata: {
                        glpi: type === 'INTERNAL_NOTE' ? metadata(value, extra) : publicMetadata(kind, value, extra),
                        source: 'glpi', recordType: kind,
                    },
                });
            }

            function attach(documentId: number, link: SourceRow | undefined, isInternal: boolean) {
                const document = documents.get(documentId);
                const previous = attachments.get(documentId);
                const internal = isInternal || Boolean(previous?.isInternal) || Boolean(row.is_deleted);
                attachments.set(documentId, {
                    id: id('attachment', `${sourceId}/${documentId}`), sourceId: documentId,
                    filename: text(document?.filename) || text(document?.name) || `GLPI document #${documentId}`,
                    relativePath: text(document?.filepath), mime: text(document?.mime).toLowerCase(), sha1: text(document?.sha1sum),
                    isInternal: internal, isUnavailable: !document || Boolean(document.is_deleted || document.is_blacklisted),
                    uploaderId: actor(link?.users_id || document?.users_id), createdAt: date(link?.date, link?.date_creation, document?.date_creation) ?? createdAt,
                });
            }

            function linkedDocuments(type: string, itemId: number, internal: boolean) {
                for (const link of documentLinks.get(`${type}/${itemId}`) ?? []) attach(number(link.documents_id), link, internal);
            }

            const technicians = new Set(seenActors(2));
            const opened = date(row.date, row.date_creation);
            const resolvedAt = date(row.solvedate);
            const confirmedStaff = (item: SourceRow) => {
                const key = number(item.users_id);
                const userId = id('user', key);
                return !row.is_deleted && key > 0 && people.has(key) && technicians.has(userId) && !requesters.includes(userId);
            };
            let firstPublicResponseAt: Date | undefined;
            const creatorId = number(row.users_id_recipient) > 0 ? actor(row.users_id_recipient) : requesterId;
            // The sentence CompDesk writes for its own tickets, which the ticket page shows in the reader's language.
            event('created', { id: sourceId }, 'CREATED', `Ticket created: ${title}`, creatorId, createdAt);
            for (const item of followups.get(sourceId) ?? []) {
                const internal = item.is_private !== 0;
                const timestamp = date(item.date, item.date_creation);
                const staffReply = Boolean(!internal && opened && timestamp && timestamp >= opened && confirmedStaff(item));
                if (staffReply && timestamp && (!firstPublicResponseAt || timestamp < firstPublicResponseAt)) firstPublicResponseAt = timestamp;
                const unattributed = !internal && !staffReply && !requesters.includes(actor(item.users_id));
                if (unattributed) warn('Unattributed public follow-ups');
                event('follow-up', item, internal ? 'INTERNAL_NOTE' : 'COMMENT', plain(item.content), actor(item.users_id), timestamp,
                    { staffReply, unattributed });
                linkedDocuments('ITILFollowup', item.id, internal);
            }
            for (const item of tasks.get(sourceId) ?? []) {
                const internal = item.is_private !== 0;
                event('task', item, internal ? 'INTERNAL_NOTE' : 'COMMENT', plain(item.content) || 'Task', actor(item.users_id),
                    date(item.date, item.date_creation));
                linkedDocuments('TicketTask', item.id, internal);
            }
            const solutionsForTicket = solutions.get(sourceId) ?? [];
            // GLPI 11 solutions are waiting (2), accepted (3) or refused (4). A closure alone has no known resolver.
            const final = row.status === 5 || row.status === 6;
            const matches = final && opened && resolvedAt && resolvedAt >= opened
                ? solutionsForTicket.filter(item => date(item.date_creation)?.getTime() === resolvedAt.getTime()) : [];
            const solution = matches.length === 1 && [2, 3].includes(number(matches[0].status))
                && confirmedStaff(matches[0]) ? matches[0] : undefined;
            if (final && !row.is_deleted && !solution) warn('Resolved or closed tickets without a verified resolver');
            for (const item of solutionsForTicket) {
                event('solution', item, 'INTERNAL_NOTE', headed('Solution', item.content), actor(item.users_id), date(item.date_creation),
                    { confirmedResolution: item === solution });
                linkedDocuments('ITILSolution', item.id, true);
            }
            for (const item of validations.get(sourceId) ?? []) {
                event('approval request', item, 'INTERNAL_NOTE', headed('Approval request', item.comment_submission), actor(item.users_id), date(item.submission_date));
                if (date(item.validation_date) || text(item.comment_validation)) {
                    // GLPI approvals are waiting (2), accepted (3) or refused (4).
                    event('approval response', item, 'INTERNAL_NOTE', headed(item.status === 3 ? 'Approval granted' : item.status === 4 ? 'Approval refused'
                        : 'Approval response', item.comment_validation), actor(item.users_id_validate), date(item.validation_date));
                }
                linkedDocuments('TicketValidation', item.id, true);
            }
            for (const item of [...linksFrom.get(sourceId) ?? [], ...linksTo.get(sourceId) ?? []]) {
                const first = number(item.tickets_id_1) === sourceId;
                // GLPI links two tickets (1), marks a duplicate (2), or says the first is the child (3) or the parent (4) of the second.
                const relation = item.link === 2 ? 'Duplicate ticket' : item.link === 3 || item.link === 4
                    ? (item.link === 3) === first ? 'Parent ticket' : 'Child ticket' : 'Linked ticket';
                event('ticket link', item, 'INTERNAL_NOTE', `${relation}: ${ticketKey(number(first ? item.tickets_id_2 : item.tickets_id_1))}`, historyUser(), undefined);
            }
            linkedDocuments('Ticket', sourceId, false);
            for (const document of directDocuments.get(sourceId) ?? []) {
                if (!attachments.has(document.id)) attach(document.id, undefined, true);
            }
            // What GLPI keeps in its history tab and side panels stays out of the conversation. It is counted for the
            // preview and, on request, gathered in one note per ticket.
            const sections: [string, string[]][] = [
                ['Changes', (logs.get(sourceId) ?? []).map(item => `${stamp(item.date_mod)} · ${nameText(item.user_name) || 'Unknown'} · field ${item.id_search_option ?? 0}`
                    + (number(item.linked_action) ? `, action ${item.linked_action}` : '')
                    + (oneLine(item.old_value) || oneLine(item.new_value) ? `: ${oneLine(item.old_value)} → ${oneLine(item.new_value)}` : ''))],
                ...relations.map(({ label, entries }): [string, string[]] => [label, (entries.get(sourceId) ?? []).map(item => [`#${item.id}`,
                    ...Object.entries(item).filter(([field, value]) => field !== 'id' && field !== 'tickets_id' && value !== null && value !== undefined && value !== '')
                        .map(([field, value]) => `${field.replaceAll('_', ' ')} ${value instanceof Date ? stamp(value) : oneLine(value)}`)].join(' · '))]),
            ];
            const documentList = [...attachments.values()].map(document => `#${document.sourceId} · ${document.filename}`);
            technical('Ticket details', 1);
            technical('Document lists', Math.min(documentList.length, 1));
            for (const [label, entries] of sections) technical(label, entries.length);
            if (options.technicalHistory) {
                const roles: Record<number, string> = { 1: 'requester', 2: 'assigned', 3: 'observer' };
                const lines = [
                    `Source ticket #${sourceId} · status ${row.status ?? '?'} · priority ${row.priority ?? '?'} · urgency ${row.urgency ?? '?'} · impact ${row.impact ?? '?'}`
                        + ` · entity #${entity} · category #${number(row.itilcategories_id)} · request type #${number(row.requesttypes_id)} · times in UTC`,
                    ...ticketUsers.map(entry => `Participant: user #${entry.users_id ?? 0}${text(entry.alternative_email) ? ` ${text(entry.alternative_email)}` : ''}`
                        + ` (${roles[number(entry.type)] ?? `type ${entry.type ?? 0}`})`),
                    ...[...sections, ['Documents', documentList] as const].flatMap(([label, entries]) => entries.length ? ['', label, ...entries] : []),
                ];
                // One note per ticket at most, within the length CompDesk accepts for a note, cut on a whole line.
                let content = lines.join('\n');
                if (content.length > noteLimit) {
                    let kept = lines.length;
                    for (let length = content.length; length > noteLimit - 60 && kept > 1; kept--) length -= lines[kept - 1].length + 1;
                    content = [...lines.slice(0, kept), `… ${lines.length - kept} more lines are in the GLPI backup.`].join('\n');
                    if (preview) truncatedNotes++;
                }
                event('technical history', row, 'INTERNAL_NOTE', content, historyUser(), date(row.date_mod) ?? createdAt, { participants: ticketUsers.map(
                    entry => ({ users_id: entry.users_id ?? null, type: entry.type ?? null, alternative_email: text(entry.alternative_email) || null })) });
            }

            const assignments = [...technicians].map(userId => ({
                id: id('assignment', `${sourceId}/${userId}`), ticketId, userId, assignedById: historyUser(),
                assignedAt: date(row.takeintoaccountdate) ?? createdAt,
            }));
            const watchers = [...new Set([...requesters.slice(1), ...seenActors(3)])].filter(userId => userId !== requesterId).map(userId => ({
                id: id('watcher', `${sourceId}/${userId}`), ticketId, userId,
            }));
            const fieldValues: Record<string, string | boolean> = {};
            for (const item of storedFields.get(sourceId) ?? []) {
                const field = ticketFields.get(number(item.plugin_fields_fields_id));
                const value = field && fieldValue(field.type, item.value);
                if (field && value !== undefined) fieldValues[field.fieldKey] = value;
            }
            if (preview) for (const key of Object.keys(fieldValues)) fieldValueCounts[key] = (fieldValueCounts[key] ?? 0) + 1;
            return {
                sourceId, timeline, assignments, watchers, documents: [...attachments.values()], fieldValues,
                data: {
                    id: ticketId, key: ticketKey(sourceId), title, description: plain(row.content) || null,
                    status: row.is_deleted ? 'WITHDRAWN' : statuses[number(row.status)] ?? 'NEW',
                    priority: priorities[number(row.priority)] ?? 'NORMAL', severity: severities[number(row.impact)] ?? null,
                    queueId: queue(entity), categoryId: category(entity, number(row.itilcategories_id)), requesterId,
                    createdAt, updatedAt: date(row.date_mod) ?? createdAt,
                    dueAt: date(row.time_to_resolve, row.internal_time_to_resolve),
                    firstPublicResponseAt, resolvedAt, closedAt: date(row.closedate), firstAssignedAt: date(row.takeintoaccountdate),
                } satisfies Omit<Prisma.TicketCreateManyInput, 'resolvedTemplateId' | 'resolvedTemplateVersion' | 'formSchemaSnapshot'>,
            };
        });
    }

    const translations = by(rows('knowbaseitemtranslations'), 'knowbaseitems_id');
    const articleCategories = by(rows('knowbaseitems_knowbaseitemcategories'), 'knowbaseitems_id');
    const knowledgeCategories = indexed('knowbaseitemcategories');
    const collections = new Map<number, Prisma.HelpCollectionCreateManyInput>();
    const articles = rows('knowbaseitems').map(row => {
        const articleTranslations = translations.get(row.id) ?? [];
        const choose = (language: string) => articleTranslations.find(item => new RegExp(`^${language}(?:_|-|$)`, 'i').test(text(item.language)));
        const en = choose('en');
        const fr = choose('fr');
        const primaryCategory = number(articleCategories.get(row.id)?.[0]?.knowbaseitemcategories_id);
        const collectionId = id('help-collection', primaryCategory);
        const knowledgeCategory = knowledgeCategories.get(primaryCategory);
        const collectionName = nameText(knowledgeCategory?.name) || named(knowledgeCategory, '');
        collections.set(primaryCategory, { id: collectionId, slug: slug(collectionName || 'knowledge-base', collectionId),
            titleEn: collectionName || 'Knowledge base', titleFr: collectionName || 'Base de connaissances', isPublished: false });
        const title = nameText(row.name) || `GLPI article #${row.id}`;
        const content = plain(row.answer);
        const articleId = id('help-article', row.id);
        return {
            id: articleId, collectionId, slug: slug(title, articleId), isPublished: false,
            titleEn: nameText(en?.name) || title, titleFr: nameText(fr?.name) || title,
            contentEn: plain(en?.answer) || content, contentFr: plain(fr?.answer) || content,
            summaryEn: plain(row.description) || null, summaryFr: plain(row.description) || null,
            createdAt: date(row.date_creation) ?? epoch, updatedAt: date(row.date_mod, row.date_creation) ?? epoch,
        };
    });

    function finishPreview() {
        preview = false;
        const form = options.ticketFields;
        return { users: [...users.values()], groups, groupMembers, queues: [...queues.values()], categories: [...categories.values()],
            collections: [...collections.values()], articles, warnings: counts, identities, entityLinks, entraReview, fieldValueCounts, ticketKeyExample, renamed, technicalRecords, truncatedNotes,
            ticketForm: form?.fields.length ? { id: form.id, name: form.name, fields: form.fields.map(field => field.data) } : undefined };
    }
    return { mapTickets, finishPreview };
}

export function buildMigration(data: SourceData, source: string, destinationEmails: ReadonlyMap<string, string>, options?: MapperOptions) {
    const mapper = createMigrationMapper(data, source, destinationEmails, false, options);
    const tickets = mapper.mapTickets(data);
    return { ...mapper.finishPreview(), tickets };
}

export type Migration = ReturnType<ReturnType<typeof createMigrationMapper>['finishPreview']>;
export type MigrationTicket = ReturnType<typeof buildMigration>['tickets'][number];
export type TicketPages = () => AsyncIterable<MigrationTicket[]>;
