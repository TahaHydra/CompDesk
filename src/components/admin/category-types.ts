export interface CategoryDepartment {
    id: string;
    name: string;
    isActive?: boolean;
    organization?: { id: string; name: string } | null;
    defaultTemplateId?: string | null;
    defaultTemplate?: { id: string; name: string } | null;
}

export interface CategoryTemplate { id: string; name: string; isSystemDefault: boolean; archivedAt: string | null }

export interface AdminCategory {
    id: string;
    queueId: string;
    templateId: string | null;
    name: string;
    description: string | null;
    isActive: boolean;
    archivedAt: string | null;
    template: { id: string; name: string } | null;
    _count: { tickets: number };
    suggestedArticles?: Array<{ articleId: string }>;
}

export type CategoryStatusFilter = 'all' | 'active' | 'archived';

/** Categories matching the filters, grouped by department. Departments without a match are left out while filtering. */
export function groupCategories(
    departments: readonly CategoryDepartment[],
    categories: readonly AdminCategory[],
    filters: { queueId: string; status: CategoryStatusFilter; search: string },
) {
    const needle = filters.search.trim().toLocaleLowerCase();
    const filtering = Boolean(needle) || filters.status !== 'all';
    const matching = categories.filter((category) => (filters.status === 'all' || category.isActive === (filters.status === 'active'))
        && (!needle || `${category.name}\n${category.description ?? ''}`.toLocaleLowerCase().includes(needle)));
    return departments
        .filter((department) => filters.queueId === 'all' || department.id === filters.queueId)
        .map((department) => ({
            department,
            total: categories.filter((category) => category.queueId === department.id).length,
            // Archived categories follow the active ones; each part keeps the server's name order.
            categories: matching.filter((category) => category.queueId === department.id).sort((left, right) => Number(right.isActive) - Number(left.isActive)),
        }))
        .filter((group) => !filtering || group.categories.length > 0);
}

export interface CategoryOrder { column: 'name' | 'status' | 'form' | 'tickets' | ''; direction: 'asc' | 'desc' }

/** Orders the categories of one department. Without a column they keep the order they came in. */
export function sortCategories(categories: AdminCategory[], { column, direction }: CategoryOrder, form: (category: AdminCategory) => string, language: string): AdminCategory[] {
    if (!column) return categories;
    const { compare } = new Intl.Collator(language, { numeric: true, sensitivity: 'base' });
    const difference = (left: AdminCategory, right: AdminCategory) =>
        column === 'tickets' ? left._count.tickets - right._count.tickets
            : column === 'status' ? Number(right.isActive) - Number(left.isActive)
                : column === 'form' ? compare(form(left), form(right)) : compare(left.name, right.name);
    return [...categories].sort((left, right) => (direction === 'asc' ? 1 : -1) * difference(left, right));
}
