export const PAGE_SIZES = [10, 25, 50, 100] as const;
export type ListPage = { page: number; limit: number; q: string };
export const FIRST_PAGE: ListPage = { page: 1, limit: 25, q: '' };

export function parsePage(params: URLSearchParams): ListPage | undefined {
    const page = params.get('page') ?? '1';
    const limit = PAGE_SIZES.find((size) => String(size) === (params.get('limit') ?? '25'));
    const q = params.get('q') ?? '';
    if (!/^[1-9]\d{0,5}$/.test(page) || !limit || q.length > 100 || q.includes('\0')) return;
    return { page: Number(page), limit, q: q.trim() };
}
