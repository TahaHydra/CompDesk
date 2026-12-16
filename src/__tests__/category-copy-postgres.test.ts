import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { copyCategories } from '@/lib/category-copy';

// CI provides a migrated PostgreSQL service. Local runs can opt in using a test URL.
// Everything happens in one transaction that is always rolled back.
const url = process.env.CATEGORY_TEST_DATABASE_URL ?? (process.env.CI ? process.env.DATABASE_URL : undefined);
const postgresTest = url ? it : it.skip;

class Rollback extends Error {}

postgresTest('copies are independent, repeatable and leave tickets and existing categories alone', async () => {
    const database = new PrismaClient({ datasourceUrl: url });
    const suffix = randomUUID().slice(0, 8);
    try {
        await expect(database.$transaction(async (tx) => {
            const [it, hr, finance] = await Promise.all(['IT', 'HR', 'Finance'].map((name) => tx.queue.create({ data: { name: `${name} ${suffix}` } })));
            const collection = await tx.helpCollection.create({ data: { slug: `c-${suffix}`, titleEn: 'Guides', titleFr: '' } });
            const article = (name: string, isPublished: boolean) => tx.helpArticle.create({ data: { collectionId: collection.id, slug: `${name}-${suffix}`, titleEn: name, titleFr: '', contentEn: 'Text', contentFr: '', isPublished } });
            const [published, draft] = [await article('published', true), await article('draft', false)];
            const source = await tx.category.create({
                data: { queueId: it.id, name: 'Access', description: 'Badges', suggestedArticles: { create: [{ articleId: draft.id, sortOrder: 0 }, { articleId: published.id, sortOrder: 1 }] } },
            });
            const archived = await tx.category.create({ data: { queueId: finance.id, name: 'access', description: 'Old', isActive: false, archivedAt: new Date() } });

            const request = { categoryIds: [source.id], queueIds: [it.id, hr.id, finance.id], preview: false };
            const preview = await copyCategories(tx, { ...request, preview: true });
            expect(preview.copies.map((item) => item.outcome).sort()).toEqual(['archived', 'create']);
            expect(await tx.category.count({ where: { queueId: hr.id } })).toBe(0);

            const first = await copyCategories(tx, request);
            expect(first.created).toHaveLength(1);
            const copy = await tx.category.findFirstOrThrow({ where: { queueId: hr.id }, include: { suggestedArticles: true, _count: { select: { tickets: true } } } });
            expect(copy).toMatchObject({ name: 'Access', description: 'Badges', isActive: true, archivedAt: null, _count: { tickets: 0 } });
            expect(copy.suggestedArticles.map((link) => link.articleId)).toEqual([published.id]);

            expect((await copyCategories(tx, request)).created).toEqual([]);
            await tx.category.update({ where: { id: source.id }, data: { description: 'Changed later' } });
            expect((await tx.category.findUniqueOrThrow({ where: { id: copy.id } })).description).toBe('Badges');
            expect(await tx.category.findUniqueOrThrow({ where: { id: archived.id } })).toMatchObject({ description: 'Old', isActive: false });
            throw new Rollback();
        }, { timeout: 20_000 })).rejects.toBeInstanceOf(Rollback);
    } finally {
        await database.$disconnect();
    }
}, 30_000);
