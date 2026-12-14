'use client';

import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { PAGE_SIZES } from '@/lib/list-pagination';

export function ListPagination({ page, limit, total, onChange, busy }: {
    page: number; limit: number; total: number; busy: boolean;
    onChange: (page: number, limit: number) => void;
}) {
    const { t } = useLanguage();
    const pages = Math.max(1, Math.ceil(total / limit));
    if (total <= PAGE_SIZES[0] && page === 1 && limit === 25) return null;
    return (
        <nav className="flex flex-wrap items-center justify-between gap-2 text-sm" aria-label={t('Pagination')}>
            <div className="flex items-center gap-2 text-muted-foreground">
                <Select value={String(limit)} disabled={busy} onValueChange={(value) => onChange(1, Number(value))}>
                    <SelectTrigger aria-label={t('Page size')} className="h-9 w-20"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        {PAGE_SIZES.map((size) => <SelectItem key={size} value={String(size)}>{size}</SelectItem>)}
                    </SelectContent>
                </Select>
                <span>{t('per page')}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
                <span role="status" className="text-muted-foreground">{t('Page {page} of {pages}', { page, pages })}</span>
                <Button type="button" size="sm" variant="outline" disabled={busy || page <= 1} onClick={() => onChange(Math.min(pages, page - 1), limit)}>{t('Previous')}</Button>
                <Button type="button" size="sm" variant="outline" disabled={busy || page >= pages} onClick={() => onChange(page + 1, limit)}>{t('Next')}</Button>
            </div>
        </nav>
    );
}
