import { z } from 'zod';

export const logTextFilter = z.string().trim().max(200).optional();
export const logDateFilter = z.union([z.iso.date(), z.literal('')]).optional();
/** An exact moment. The screens send these, so that a day starts at midnight where the reader is. */
export const logMoment = z.iso.datetime().optional();
export const maxLogPage = 1_000_000;
export const logPage = z.coerce.number().int().min(1).max(maxLogPage).default(1);
export const logSortDirection = z.enum(['asc', 'desc']);
export type LogSortDirection = z.infer<typeof logSortDirection>;

export function escapeLogPattern(value: string) {
    return value.replace(/[\\%_]/g, '\\$&');
}

export function logDateBounds({ dateFrom, dateTo, createdFrom, createdBefore }: { dateFrom?: string; dateTo?: string; createdFrom?: string; createdBefore?: string }) {
    if (!dateFrom && !dateTo && !createdFrom && !createdBefore) return undefined;
    return {
        ...(createdFrom ? { gte: new Date(createdFrom) } : {}),
        ...(createdBefore ? { lt: new Date(createdBefore) } : {}),
        ...(dateFrom ? { gte: new Date(dateFrom + 'T00:00:00Z') } : {}),
        ...(dateTo ? { lte: new Date(dateTo + 'T23:59:59.999Z') } : {}),
    };
}
