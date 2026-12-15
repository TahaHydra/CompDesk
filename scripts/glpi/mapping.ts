import { createRequire } from 'node:module';
import type { Prisma, TicketStatus, Priority, Severity, TimelineEventType } from '@prisma/client';
import { v5 as uuid } from 'uuid';
import { z } from 'zod';
import type { SourceData, SourceRow, SourceTable } from './source';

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

function plain(value: unknown): string {
    const raw = text(value);
    if (!/<[a-z!][^>]*>/i.test(raw) && !/&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(raw)) return raw;
    return text(convert(raw, {
        wordwrap: false,
        limits: { maxInputLength: Infinity },
        selectors: [
            { selector: 'a', options: { ignoreHref: true } },
            ...['img', 'script', 'style', 'iframe', 'object', 'template'].map(selector => ({ selector, format: 'skip' })),
        ],
    }));
}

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
    groups_tickets: 'Group participant',
    ticketcosts: 'Cost',
    ticketsatisfactions: 'Satisfaction survey',
    items_tickets: 'Linked item',
    problems_tickets: 'Linked problem',
    changes_tickets: 'Linked change',
    suppliers_tickets: 'Supplier participant',
    itils_projects: 'Linked project',
    pendingreasons_items: 'Pending reason',
    knowbaseitems_items: 'Linked knowledge article',
} as const;

export function migrationId(source: string, type: string, id: string | number) {
    return uuid(`${source}/${type}/${id}`, namespace);
}

// Match the administration editors' 100-character limit. Keep the distinguishing ID even on deep paths.
function displayName(prefix: string, path: string, id: number) {
    const suffix = ` (#${id})`;
    const available = 100 - prefix.length - suffix.length;
    const label = path.length <= available ? path : '…' + path.slice(1 - available).replace(/^[\uDC00-\uDFFF]/, '');
    return prefix + label + suffix;
}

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

export function createMigrationMapper(data: SourceData, source: string, destinationEmails: ReadonlyMap<string, string>, entityOrganizations = false) {
    const rows = (table: SourceTable) => data.get(table) ?? [];
    const id = (type: string, key: number | string) => migrationId(source, type, key);
    const ticketKey = (key: number) => `GLPI-${source.toUpperCase()}-${key}`;
    const named = (row: SourceRow | undefined, defaultName: string) => text(row?.completename) || text(row?.name) || defaultName;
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
        const originalName = [text(person?.firstname), text(person?.realname)].filter(Boolean).join(' ');
        const email = usableAddress ?? `${userId}@glpi-migration.invalid`;
        occupiedEmails.set(email, userId);
        const createdAt = date(person?.date_creation, person?.date_mod) ?? epoch;
        const language = text(person?.language).toLowerCase().split(/[-_]/)[0];
        users.set(userId, {
            id: userId, email, name: originalName || text(person?.name) || text(person?.nickname) || label || `GLPI user #${key}`,
            jobTitle: text(jobTitles.get(number(person?.usertitles_id))?.name) || null,
            ...(language === 'fr' || language === 'en' ? { preferredLanguage: language, languageChosenAt: importedAt } : {}),
            role: 'USER', isActive: false, createdAt, updatedAt: date(person?.date_mod) ?? createdAt,
        });
        return userId;
    }

    for (const person of [...people.values()].sort(emailPriority)) user(person.id);
    const historyUser = () => user('history', 'GLPI history');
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
    function queue(entity: number) {
        const queueId = id('department', entity);
        if (!queues.has(entity)) {
            const info = entities.get(entity);
            if (!info) warn('Missing GLPI entities represented by private departments');
            const path = named(info, entity ? `Entity #${entity}` : 'Root');
            const name = displayName(`GLPI ${source} · `, path, entity);
            if (branches) {
                const top = branches.get(entity) ?? null;
                const root = top === null ? undefined : entities.get(top);
                entityLinks.push({
                    entityId: entity, path, departmentId: queueId, departmentName: name, topLevelEntityId: top,
                    organizationId: top === null ? null : id('organization', top),
                    organizationName: top === null ? null : displayName(`GLPI ${source} · `, text(root?.name) || named(root, top ? `Entity #${top}` : 'Root'), top),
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
            categories.set(categoryId, { id: categoryId, queueId: queue(entity),
                name: displayName('', named(row, 'Imported category'), key), description: plain(row?.comment) || null,
                isActive: row?.is_helpdeskvisible === 1,
                createdAt: date(row?.date_creation) ?? epoch, updatedAt: date(row?.date_mod, row?.date_creation) ?? epoch });
        }
        return categoryId;
    }
    for (const row of categoryRows.values()) category(number(row.entities_id), row.id);

    function mapTickets(batch: SourceData) {
        const rows = (table: SourceTable) => batch.get(table) ?? [];
        const participants = by(rows('tickets_users'), 'tickets_id');
        const followups = by(rows('itilfollowups'), 'items_id');
        const tasks = by(rows('tickettasks'), 'tickets_id');
        const solutions = by(rows('itilsolutions'), 'items_id');
        const logs = by(rows('logs'), 'items_id');
        const validations = by(rows('ticketvalidations'), 'tickets_id');
        const linksFrom = by(rows('tickets_tickets'), 'tickets_id_1');
        const linksTo = by(rows('tickets_tickets'), 'tickets_id_2');
        const relations = (Object.entries(relatedTables) as [keyof typeof relatedTables, string][]).map(([table, label]) => ({
            table, label, entries: by(rows(table), ['itils_projects', 'pendingreasons_items', 'knowbaseitems_items'].includes(table)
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
            const createdAt = date(row.date, row.date_creation, row.date_mod) ?? epoch;
            if (entityOrganizations && (typeof row.entities_id !== 'number' || !Number.isSafeInteger(row.entities_id) || row.entities_id < 0)) {
                throw new Error(`GLPI ticket #${sourceId} has no valid entity ID. Check glpi_tickets.entities_id before importing organizations.`);
            }
            const entity = number(row.entities_id);
            const title = text(row.name) || `GLPI ticket #${sourceId}`;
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
            if (!text(row.name)) warn('Tickets with generated titles');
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
            event('created', { id: sourceId }, 'CREATED', `Imported GLPI ticket #${sourceId}`, creatorId, createdAt);
            event('ticket details', row, 'INTERNAL_NOTE', [
                `GLPI ticket #${sourceId}`,
                `Source status: ${row.status ?? 'unknown'}. Priority: ${row.priority ?? 'unknown'}. Urgency: ${row.urgency ?? 'unknown'}. Impact: ${row.impact ?? 'unknown'}.`,
                `Source entity #${entity}. Category #${number(row.itilcategories_id)}. Request type #${number(row.requesttypes_id)}.`,
                ...ticketUsers.map(entry => `Participant: GLPI user #${entry.users_id ?? 0}, type ${entry.type ?? 0}${text(entry.alternative_email) ? `, email ${text(entry.alternative_email)}` : ''}.`),
            ].join('\n'), historyUser(), createdAt);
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
                event('task', item, internal ? 'INTERNAL_NOTE' : 'COMMENT', `GLPI task\n${plain(item.content)}`.trim(), actor(item.users_id),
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
                event('solution', item, 'INTERNAL_NOTE', `GLPI solution\n${plain(item.content)}`.trim(), actor(item.users_id), date(item.date_creation),
                    { confirmedResolution: item === solution });
                linkedDocuments('ITILSolution', item.id, true);
            }
            for (const item of logs.get(sourceId) ?? []) {
                event('change log', item, 'INTERNAL_NOTE', [
                    `GLPI change #${item.id} · ${text(item.user_name) || 'Unknown actor'}`,
                    `Field #${item.id_search_option ?? 0} · Action #${item.linked_action ?? 0}`,
                    [plain(item.old_value), plain(item.new_value)].join(' → '),
                ].join('\n'), historyUser(), date(item.date_mod));
            }
            for (const item of validations.get(sourceId) ?? []) {
                event('approval request', item, 'INTERNAL_NOTE', `GLPI approval request\n${plain(item.comment_submission)}`.trim(),
                    actor(item.users_id), date(item.submission_date));
                if (date(item.validation_date) || text(item.comment_validation)) {
                    event('approval response', item, 'INTERNAL_NOTE', `GLPI approval response (status ${item.status ?? '?'})\n${plain(item.comment_validation)}`.trim(),
                        actor(item.users_id_validate), date(item.validation_date));
                }
                linkedDocuments('TicketValidation', item.id, true);
            }
            for (const item of [...linksFrom.get(sourceId) ?? [], ...linksTo.get(sourceId) ?? []]) {
                const other = number(item.tickets_id_1) === sourceId ? item.tickets_id_2 : item.tickets_id_1;
                event('ticket link', item, 'INTERNAL_NOTE', `Linked ticket: ${ticketKey(number(other))} (GLPI link type ${item.link})`, historyUser(), undefined);
            }
            for (const { table, label, entries } of relations) {
                for (const item of entries.get(sourceId) ?? []) {
                    const details = Object.entries(item).filter(([field, value]) => field !== 'id' && field !== 'tickets_id'
                        && value !== null && value !== undefined).map(([field, value]) => `${field.replaceAll('_', ' ')}: ${value instanceof Date
                        ? date(value)?.toISOString() ?? '' : plain(String(value))}`);
                    event(table, item, 'INTERNAL_NOTE', [`GLPI ${label} #${item.id}`, ...details].join('\n'),
                        historyUser(), date(item.date_answered, item.date_begin, item.begin_date));
                }
            }
            linkedDocuments('Ticket', sourceId, false);
            for (const document of directDocuments.get(sourceId) ?? []) {
                if (!attachments.has(document.id)) attach(document.id, undefined, true);
            }
            if (attachments.size) {
                event('source documents', { id: sourceId }, 'INTERNAL_NOTE', ['GLPI document references',
                    ...[...attachments.values()].map(document => `#${document.sourceId} · ${document.filename}`)].join('\n'),
                historyUser(), createdAt);
            }

            const assignments = [...technicians].map(userId => ({
                id: id('assignment', `${sourceId}/${userId}`), ticketId, userId, assignedById: historyUser(),
                assignedAt: date(row.takeintoaccountdate) ?? createdAt,
            }));
            const watchers = [...new Set([...requesters.slice(1), ...seenActors(3)])].filter(userId => userId !== requesterId).map(userId => ({
                id: id('watcher', `${sourceId}/${userId}`), ticketId, userId,
            }));
            return {
                sourceId, timeline, assignments, watchers, documents: [...attachments.values()],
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
        const collectionTitle = `GLPI ${source} · ${named(knowledgeCategories.get(primaryCategory), 'Knowledge base')}`;
        collections.set(primaryCategory, { id: collectionId, slug: `glpi-${source}-kb-${primaryCategory}`,
            titleEn: collectionTitle, titleFr: collectionTitle, isPublished: false });
        const title = plain(row.name) || `GLPI article #${row.id}`;
        const content = plain(row.answer);
        return {
            id: id('help-article', row.id), collectionId, slug: `glpi-${source}-article-${row.id}`, isPublished: false,
            titleEn: plain(en?.name) || title, titleFr: plain(fr?.name) || title,
            contentEn: plain(en?.answer) || content, contentFr: plain(fr?.answer) || content,
            summaryEn: plain(row.description) || null, summaryFr: plain(row.description) || null,
            createdAt: date(row.date_creation) ?? epoch, updatedAt: date(row.date_mod, row.date_creation) ?? epoch,
        };
    });

    function finishPreview() {
        preview = false;
        return { users: [...users.values()], groups, groupMembers, queues: [...queues.values()], categories: [...categories.values()],
            collections: [...collections.values()], articles, warnings: counts, identities, entityLinks };
    }
    return { mapTickets, finishPreview };
}

export function buildMigration(data: SourceData, source: string, destinationEmails: ReadonlyMap<string, string>) {
    const mapper = createMigrationMapper(data, source, destinationEmails);
    const tickets = mapper.mapTickets(data);
    return { ...mapper.finishPreview(), tickets };
}

export type Migration = ReturnType<ReturnType<typeof createMigrationMapper>['finishPreview']>;
export type MigrationTicket = ReturnType<typeof buildMigration>['tickets'][number];
export type TicketPages = () => AsyncIterable<MigrationTicket[]>;
