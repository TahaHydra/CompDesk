import { translate, type AppLanguage } from '@/lib/i18n';
import { activeTotal, AGENT_MEASURES, type PerformanceReport } from '@/lib/statistics';
import { agentWorkbook } from '@/lib/agent-workbook';

export type AgentFormat = 'csv' | 'xlsx';
type Cell = string | number | null;

// Quote the entire field, including separators and newlines. A spreadsheet can
// still interpret a quoted field as a formula, so force such text to be literal.
function csvCell(value: Cell) {
    if (typeof value !== 'string') return value === null ? '' : String(value);
    const literal = /^[\s\p{Cf}]*[=+@\-＝＋＠－]|^[\t\n\r]/u.test(value) ? "'" + value : value;
    return '"' + literal.replaceAll('"', '""') + '"';
}

export function agentExport(data: PerformanceReport, format: AgentFormat, language: AppLanguage, department: string) {
    const t = (key: string) => translate(language, key);
    const seconds = format === 'csv' ? ' (s)' : '';
    const headers = [
        t('Agent'), t(AGENT_MEASURES.active), t(AGENT_MEASURES.answered), t(AGENT_MEASURES.replies),
        t(AGENT_MEASURES.resolved), t(AGENT_MEASURES.responseSeconds) + seconds, t('First reply samples'),
        t(AGENT_MEASURES.resolutionSeconds) + seconds, t('Resolution samples'),
    ];
    // Explicit allowlist. No internal IDs, contact details or ticket content.
    const rows = data.agents.map((agent) => [
        agent.hint ? agent.name + ' #' + agent.hint : agent.name,
        activeTotal(agent.active), agent.answered, agent.replies, agent.resolved,
        agent.responseSeconds, agent.responses, agent.resolutionSeconds, agent.resolutions,
    ]);
    const period = data.start + ' – ' + data.end + ' UTC';
    if (format === 'csv') {
        const lines = [
            [...headers, t('Department'), t('Reporting period')],
            ...rows.map((row) => [...row, department, period]),
        ];
        return '\uFEFF' + lines.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
    }
    return agentWorkbook({
        title: t('Compare agents') + '   ·   ' + rows.length,
        scope: department + '   ·   ' + period,
        note: t('Active work covers all dates.') + '   ' + t('Times are shown as hours, minutes and seconds.'),
        headers, rows,
    });
}
