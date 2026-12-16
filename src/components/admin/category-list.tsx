'use client';

import Link from 'next/link';
import { Archive, ChevronDown, CopyPlus, FileText, MoreHorizontal, Pencil, RotateCcw, Ticket, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ColumnMenu } from '@/components/ui/column-menu';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLanguage } from '@/components/providers/language-provider';
import type { AdminCategory, CategoryDepartment, CategoryOrder, CategoryTemplate } from '@/components/admin/category-types';
import { activationLabel } from '@/lib/i18n';
import { localizedTemplateText } from '@/lib/ticket-form/built-in-text';
import { cn } from '@/lib/utils';

const COLUMNS = 'lg:grid-cols-[1rem_minmax(0,2.4fr)_7rem_minmax(0,1.8fr)_6rem_2.25rem]';

export interface CategoryActions {
    onEdit: (category: AdminCategory) => void;
    onCopy: (category: AdminCategory) => void;
    onArchive: (category: AdminCategory) => void;
    onRestore: (category: AdminCategory) => void;
    onDelete: (category: AdminCategory) => void;
}

/** Headings for the wide layout; narrow rows name their values instead. */
export function CategoryListHeader({ order, onOrder }: { order: CategoryOrder; onOrder: (order: CategoryOrder) => void }) {
    const { t } = useLanguage();
    const columns = [['name', 'Category'], ['status', 'Status'], ['form', 'Ticket form'], ['tickets', 'Tickets']] as const;
    return (
        <div role="group" aria-label={t('Order by')} className={cn('hidden gap-x-4 border-b bg-muted/40 px-4 py-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground lg:grid', COLUMNS)}>
            <span />
            {columns.map(([column, label]) => (
                <span key={column} className="-ml-2">
                    <ColumnMenu label={t(label)} className="uppercase tracking-wide" sort={{
                        direction: order.column === column ? order.direction : undefined,
                        onChange: (direction) => onOrder(direction ? { column, direction } : { column: '', direction: 'asc' }),
                    }} />
                </span>
            ))}
            <span />
        </div>
    );
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** The name of the form a ticket of this category gets. */
export function categoryForm(category: AdminCategory, department: CategoryDepartment, systemTemplate: CategoryTemplate | undefined, t: Translate): string {
    return category.template?.name ?? department.defaultTemplate?.name ?? (systemTemplate ? localizedTemplateText(systemTemplate, t).name : t('System default'));
}

export function CategorySection({ department, categories, total, systemTemplate, isSuperAdmin, collapsed, selected, onToggleCollapsed, onSelect, actions }: {
    department: CategoryDepartment;
    categories: AdminCategory[];
    total: number;
    systemTemplate?: CategoryTemplate;
    isSuperAdmin: boolean;
    collapsed: boolean;
    selected: ReadonlySet<string>;
    onToggleCollapsed: () => void;
    onSelect: (ids: string[], checked: boolean) => void;
    actions: CategoryActions;
}) {
    const { t } = useLanguage();
    const contentId = `categories-${department.id}`;
    const ids = categories.map((category) => category.id);
    const selectedCount = ids.filter((id) => selected.has(id)).length;
    return (
        <section aria-label={department.name} className="border-b last:border-b-0">
            <div className="flex items-center gap-3 bg-muted/40 px-4 py-2">
                <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 accent-primary"
                    aria-label={t('Select every category shown in {name}', { name: department.name })}
                    checked={ids.length > 0 && selectedCount === ids.length}
                    ref={(element) => { if (element) element.indeterminate = selectedCount > 0 && selectedCount < ids.length; }}
                    disabled={!ids.length}
                    onChange={(event) => onSelect(ids, event.target.checked)}
                />
                <h2 className="min-w-0 flex-1 text-sm font-semibold">
                    <button
                        type="button"
                        aria-expanded={!collapsed}
                        aria-controls={contentId}
                        onClick={onToggleCollapsed}
                        className="flex w-full items-center gap-2 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform', collapsed && '-rotate-90')} aria-hidden="true" />
                        <span className="truncate">{department.name}</span>
                        {department.organization ? <span className="hidden shrink-0 text-xs font-normal text-muted-foreground sm:inline">{department.organization.name}</span> : null}
                        {department.isActive === false ? <Badge variant="inactive" className="shrink-0">{t('Inactive department')}</Badge> : null}
                        <span className="ml-auto shrink-0 text-xs font-normal text-muted-foreground">
                            {categories.length === total
                                ? t(total === 1 ? '{count} category' : '{count} categories', { count: total })
                                : t('{shown} of {count} categories', { shown: categories.length, count: total })}
                        </span>
                    </button>
                </h2>
            </div>
            <ul id={contentId} hidden={collapsed} className="divide-y">
                {categories.length ? categories.map((category) => (
                    <CategoryRow
                        key={category.id}
                        category={category}
                        department={department}
                        systemTemplate={systemTemplate}
                        isSuperAdmin={isSuperAdmin}
                        selected={selected.has(category.id)}
                        onSelect={(checked) => onSelect([category.id], checked)}
                        actions={actions}
                    />
                )) : <li className="px-4 py-3 text-sm text-muted-foreground">{t('No categories in this department.')}</li>}
            </ul>
        </section>
    );
}

export function CategoryRow({ category, department, systemTemplate, isSuperAdmin, selected, onSelect, actions }: {
    category: AdminCategory;
    department: CategoryDepartment;
    systemTemplate?: CategoryTemplate;
    isSuperAdmin: boolean;
    selected: boolean;
    onSelect: (checked: boolean) => void;
    actions: CategoryActions;
}) {
    const { t, language } = useLanguage();
    const form = categoryForm(category, department, systemTemplate, t);
    const tickets = category._count.tickets;
    const ticketsHref = `/tickets?view=all&queueId=${category.queueId}&categoryId=${category.id}`;
    const editLabel = isSuperAdmin ? t('Edit') : t('Category settings');
    return (
        <li className={cn('grid grid-cols-[1rem_minmax(0,1fr)_2.25rem] items-center gap-x-3 gap-y-1 px-4 py-2 text-sm transition-colors hover:bg-muted/30 lg:gap-x-4', COLUMNS, selected && 'bg-primary/5')}>
            <input type="checkbox" className="h-4 w-4 accent-primary" aria-label={t('Select {name}', { name: category.name })} checked={selected} onChange={(event) => onSelect(event.target.checked)} />
            <div className="min-w-0">
                <button
                    type="button"
                    onClick={() => actions.onEdit(category)}
                    className={cn('block max-w-full truncate rounded-sm text-left font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', !category.isActive && 'text-muted-foreground')}
                >
                    <span className="sr-only">{t('{label}:', { label: editLabel })} </span>{category.name}
                </button>
                {category.description ? <p className="truncate text-xs text-muted-foreground" title={category.description}>{category.description}</p> : null}
            </div>
            {/* One wrapped line on phones, three grid cells on wide screens. */}
            <div className="col-span-2 col-start-2 row-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs lg:contents">
                <span><Badge variant={category.isActive ? 'active' : 'inactive'}>{activationLabel(language, 'category', category.isActive)}</Badge></span>
                <span className="min-w-0 truncate" title={form}>
                    <span className="sr-only">{t('Effective template:')} </span>{form}
                    <span className="text-muted-foreground"> · {t(category.template ? 'Own form' : 'From the department')}</span>
                </span>
                {tickets ? (
                    <Link href={ticketsHref} className="w-fit whitespace-nowrap text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
                        {t(tickets === 1 ? '{count} ticket' : '{count} tickets', { count: tickets })}
                    </Link>
                ) : <span className="whitespace-nowrap text-muted-foreground">{t('No tickets')}</span>}
            </div>
            <div className="col-start-3 row-start-1 lg:col-start-auto lg:row-start-auto">
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon" aria-label={t('Actions for {name}', { name: category.name })}><MoreHorizontal className="h-4 w-4" /></Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-64">
                        <DropdownMenuItem onSelect={() => actions.onEdit(category)}>
                            {isSuperAdmin ? <Pencil className="mr-2 h-4 w-4" /> : <FileText className="mr-2 h-4 w-4" />}{editLabel}
                        </DropdownMenuItem>
                        {tickets ? <DropdownMenuItem asChild><Link href={ticketsHref}><Ticket className="mr-2 h-4 w-4" />{t('View tickets')}</Link></DropdownMenuItem> : null}
                        {isSuperAdmin ? (
                            <>
                                {category.isActive ? <DropdownMenuItem onSelect={() => actions.onCopy(category)}><CopyPlus className="mr-2 h-4 w-4" />{t('Copy to departments')}</DropdownMenuItem> : null}
                                <DropdownMenuSeparator />
                                {category.isActive
                                    ? <DropdownMenuItem onSelect={() => actions.onArchive(category)}><Archive className="mr-2 h-4 w-4" />{t('Archive')}</DropdownMenuItem>
                                    : <DropdownMenuItem onSelect={() => actions.onRestore(category)}><RotateCcw className="mr-2 h-4 w-4" />{t('Restore')}</DropdownMenuItem>}
                                {tickets === 0 ? <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => actions.onDelete(category)}><Trash2 className="mr-2 h-4 w-4" />{t('Delete')}</DropdownMenuItem> : null}
                            </>
                        ) : null}
                    </DropdownMenuContent>
                </DropdownMenu>
            </div>
        </li>
    );
}
