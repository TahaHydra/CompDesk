import { migrationId, type Migration, type MigrationTicket } from './mapping';

// Each label records what it created, so a rerun can tell a record deleted in CompDesk from a new one.
export const referenceKinds = ['user', 'group', 'department', 'category', 'help-collection', 'help-article', 'ticket-form'] as const;
export type ReferenceKind = typeof referenceKinds[number];
export type LedgerKind = ReferenceKind | 'ticket';
export const ledgerTables: Record<LedgerKind, string> = {
    user: 'users', group: 'groups', department: 'queues', category: 'categories',
    'help-collection': 'help_collections', 'help-article': 'help_articles', 'ticket-form': 'ticket_form_templates', ticket: 'tickets',
};
export const reportNames: Record<LedgerKind, string> = {
    user: 'users', group: 'groups', department: 'departments', category: 'categories',
    'help-collection': 'helpCollections', 'help-article': 'knowledgeArticles', 'ticket-form': 'ticketForms', ticket: 'tickets',
};
export type DeletedReferences = Record<ReferenceKind, ReadonlySet<string>>;

export function referenceIds(plan: Migration): Record<ReferenceKind, string[]> {
    return {
        user: plan.users.map(user => user.id!), group: plan.groups.map(group => group.id),
        department: plan.queues.map(queue => queue.id!), category: plan.categories.map(category => category.id!),
        'help-collection': plan.collections.map(collection => collection.id!), 'help-article': plan.articles.map(article => article.id),
        'ticket-form': plan.ticketForm ? [plan.ticketForm.id] : [],
    };
}

export function deletedIds(ids: string[], recorded: ReadonlySet<string>, existing: ReadonlySet<string>) {
    return new Set(ids.filter(id => recorded.has(id) && !existing.has(id)));
}

export const noDeletions = (): Record<ReferenceKind, Set<string>> => ({
    user: new Set(), group: new Set(), department: new Set(), category: new Set(), 'help-collection': new Set(), 'help-article': new Set(),
    'ticket-form': new Set(),
});

// Tickets need the history account as a fallback author, so a missing one is always recreated.
export function deletedUsers(ids: Set<string>, source: string) {
    ids.delete(migrationId(source, 'user', 'history'));
    return ids;
}

export const skippedReferences = (deleted: DeletedReferences, restore: boolean) => restore ? noDeletions() : deleted;

export function referencesToWrite(plan: Migration, skip: DeletedReferences) {
    const queues = plan.queues.filter(queue => !skip.department.has(queue.id!));
    const categories = plan.categories.filter(category => !skip.category.has(category.id!));
    const articles = plan.articles.filter(article => !skip['help-article'].has(article.id));
    const write = {
        users: plan.users.filter(user => !skip.user.has(user.id!)),
        groups: plan.groups.filter(group => !skip.group.has(group.id)),
        groupMembers: plan.groupMembers.filter(member => !skip.group.has(member.groupId) && !skip.user.has(member.userId)),
        queues,
        // A record whose parent was deleted in CompDesk cannot be created without it.
        categories: categories.filter(category => !skip.department.has(category.queueId)),
        collections: plan.collections.filter(collection => !skip['help-collection'].has(collection.id!)),
        articles: articles.filter(article => !skip['help-collection'].has(article.collectionId)),
    };
    return { ...write, orphaned: { categories: categories.length - write.categories.length, knowledgeArticles: articles.length - write.articles.length } };
}

// Returns undefined when the ticket's department was deleted in CompDesk.
export function ticketToWrite(ticket: MigrationTicket, skip: DeletedReferences, source: string): MigrationTicket | undefined {
    if (skip.department.has(ticket.data.queueId)) return undefined;
    const removed = skip.user;
    const category = ticket.data.categoryId && skip.category.has(ticket.data.categoryId) ? null : ticket.data.categoryId;
    if (!removed.size && category === ticket.data.categoryId) return ticket;
    const history = migrationId(source, 'user', 'history');
    const person = (id: string) => removed.has(id) ? history : id;
    return {
        ...ticket,
        data: { ...ticket.data, requesterId: person(ticket.data.requesterId), categoryId: category },
        timeline: ticket.timeline.map(event => removed.has(event.userId) ? { ...event, userId: history } : event),
        assignments: ticket.assignments.filter(item => !removed.has(item.userId)).map(item => ({ ...item, assignedById: person(item.assignedById) })),
        watchers: ticket.watchers.filter(item => !removed.has(item.userId)),
        documents: ticket.documents.map(document => removed.has(document.uploaderId) ? { ...document, uploaderId: history } : document),
    };
}
