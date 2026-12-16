import type { Prisma } from '@prisma/client';
import { PUBLISHED_ARTICLE_WHERE } from '@/lib/help-suggestions';

export const MAX_COPY_SOURCES = 100;
export const MAX_COPY_DEPARTMENTS = 100;
/** Keeps one request, and the transaction behind it, to a predictable size. */
export const MAX_COPIES = 2000;

export type CopyOutcome = 'create' | 'exists' | 'archived';
export interface CategoryCopy {
    sourceId: string;
    name: string;
    queueId: string;
    queueName: string;
    outcome: CopyOutcome;
}

interface SourceCategory { id: string; queueId: string; name: string }
interface TargetDepartment { id: string; name: string }
interface ExistingCategory { queueId: string; name: string; archivedAt: Date | null }

/** Names differing only by case or outer spaces would confuse people, so they count as the same category. */
export const categoryNameKey = (name: string) => name.trim().toLocaleLowerCase('en');

/**
 * Decides what copying does for every category and department pair. Nothing is ever overwritten: a
 * department that already has the name keeps its own category, active or archived. Running the same
 * copy again therefore creates nothing.
 */
export function planCategoryCopies(sources: readonly SourceCategory[], departments: readonly TargetDepartment[], existing: readonly ExistingCategory[]): CategoryCopy[] {
    const taken = new Map(existing.map((category) => [`${category.queueId}:${categoryNameKey(category.name)}`, category.archivedAt ? 'archived' as const : 'exists' as const]));
    const plan: CategoryCopy[] = [];
    for (const department of departments) {
        for (const source of sources) {
            if (source.queueId === department.id) continue;
            const key = `${department.id}:${categoryNameKey(source.name)}`;
            const outcome = taken.get(key) ?? 'create';
            if (outcome === 'create') taken.set(key, 'exists');
            plan.push({ sourceId: source.id, name: source.name, queueId: department.id, queueName: department.name, outcome });
        }
    }
    return plan;
}

export class CategoryCopyError extends Error {
    constructor(message: string, readonly status = 400) { super(message); }
}

export async function copyCategories(tx: Prisma.TransactionClient, input: { categoryIds: string[]; queueIds: string[]; preview: boolean }) {
    const [sources, departments] = await Promise.all([
        tx.category.findMany({
            where: { id: { in: input.categoryIds } },
            select: {
                id: true, queueId: true, name: true, description: true, templateId: true, archivedAt: true, isActive: true,
                template: { select: { isActive: true, archivedAt: true } },
                suggestedArticles: { where: { article: PUBLISHED_ARTICLE_WHERE }, select: { articleId: true, sortOrder: true } },
            },
            orderBy: { name: 'asc' },
        }),
        tx.queue.findMany({ where: { id: { in: input.queueIds } }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    ]);
    if (sources.length !== input.categoryIds.length) throw new CategoryCopyError('Category not found', 404);
    if (departments.length !== input.queueIds.length) throw new CategoryCopyError('Department not found', 404);
    if (sources.some((source) => !source.isActive || source.archivedAt)) throw new CategoryCopyError('Restore an archived category before copying it', 409);

    const existing = await tx.category.findMany({ where: { queueId: { in: input.queueIds } }, select: { queueId: true, name: true, archivedAt: true } });
    const copies = planCategoryCopies(sources, departments, existing);
    const pending = copies.filter((copy) => copy.outcome === 'create');
    if (input.preview || pending.length === 0) return { copies, created: [] };

    const bySourceId = new Map(sources.map((source) => [source.id, source]));
    const created = await tx.category.createManyAndReturn({
        data: pending.map((copy) => {
            const source = bySourceId.get(copy.sourceId)!;
            // A form archived since it was chosen is not handed on; the copy inherits its department's form.
            const usableTemplate = source.template?.isActive && !source.template.archivedAt;
            return { queueId: copy.queueId, name: source.name, description: source.description, templateId: usableTemplate ? source.templateId : null };
        }),
        skipDuplicates: true,
        select: { id: true, queueId: true, name: true },
    });
    const sourceByName = new Map(pending.map((copy) => [`${copy.queueId}:${copy.name}`, bySourceId.get(copy.sourceId)!]));
    const suggestions = created.flatMap((category) => (sourceByName.get(`${category.queueId}:${category.name}`)?.suggestedArticles ?? [])
        .map((suggestion) => ({ categoryId: category.id, articleId: suggestion.articleId, sortOrder: suggestion.sortOrder })));
    if (suggestions.length) await tx.categoryHelpArticle.createMany({ data: suggestions });
    return { copies, created: created.map((category) => ({ ...category, sourceId: sourceByName.get(`${category.queueId}:${category.name}`)!.id })) };
}
