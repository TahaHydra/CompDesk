import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Download, FileSpreadsheet, FileText, Loader2 } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/use-toast';
import type { AgentFormat } from '@/lib/agent-export';
import { MAX_AGENT_EXPORT } from '@/lib/statistics';

type ExportProps = {
    query: string;
    total: number;
    selection: string[];
    onlySelected: boolean;
    disabled: boolean;
};

export function AgentExportMenu({ query, total, selection, onlySelected, disabled }: ExportProps) {
    const { t, language } = useLanguage();
    const [pending, setPending] = useState(false);
    const request = useRef<AbortController | null>(null);
    useEffect(() => () => request.current?.abort(), []);
    const number = new Intl.NumberFormat(language).format;
    const Icon = pending ? Loader2 : Download;

    async function download(format: AgentFormat, selected: boolean) {
        if (disabled || request.current) return;
        const params = new URLSearchParams(query);
        params.delete('page');
        params.delete('limit');
        if (selected) {
            // Checked names can span searches and activity filters.
            params.delete('q');
            params.delete('activity');
            params.set('selected', selection.join(','));
        }
        params.set('format', format);
        params.set('language', language);
        const controller = new AbortController();
        request.current = controller;
        setPending(true);
        try {
            const response = await fetch('/api/statistics?' + params, { cache: 'no-store', signal: controller.signal });
            if (response.status === 413) {
                toast({ variant: 'destructive', title: t('Narrow your filters to export up to {count} agents.', { count: number(MAX_AGENT_EXPORT) }) });
                return;
            }
            const mime = format === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
            if (!response.ok || response.headers.get('Content-Type')?.split(';')[0] !== mime) throw new Error('Invalid export');
            const file = await response.blob();
            if (controller.signal.aborted) return;
            const link = document.createElement('a');
            link.href = URL.createObjectURL(file);
            link.download = response.headers.get('Content-Disposition')?.match(/filename="(CompDesk-agents-[\d-]+\.(?:xlsx|csv))"/)?.[1]
                ?? 'CompDesk-agents.' + format;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
        } catch {
            if (!controller.signal.aborted) toast({ variant: 'destructive', title: t('Export failed. Refresh the report and try again.') });
        } finally {
            request.current = null;
            setPending(false);
        }
    }

    function options(selected: boolean) {
        const label = selected ? 'Selected agents ({count})' : 'All results ({count})';
        return (
            <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                    {t(label, { count: number(selected ? selection.length : total) })}
                </DropdownMenuLabel>
                <DropdownMenuItem onSelect={() => void download('xlsx', selected)}>
                    <FileSpreadsheet className="mr-2 h-4 w-4 text-teal-700 dark:text-teal-300" aria-hidden />
                    {t('Excel workbook')} <span className="ml-auto pl-4 text-xs text-muted-foreground">.xlsx</span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void download('csv', selected)}>
                    <FileText className="mr-2 h-4 w-4" aria-hidden />
                    {t('CSV file')} <span className="ml-auto pl-4 text-xs text-muted-foreground">.csv</span>
                </DropdownMenuItem>
            </>
        );
    }

    const showAll = !onlySelected && total > 0;
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" disabled={disabled || pending || (!showAll && !selection.length)} className="gap-2">
                    <Icon className={pending ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} aria-hidden />
                    {pending ? t('Exporting…') : t('Export')}
                    <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52">
                {showAll && options(false)}
                {showAll && selection.length > 0 && <DropdownMenuSeparator />}
                {selection.length > 0 && options(true)}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
