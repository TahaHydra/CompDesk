import * as categoryTypes from '@/components/admin/category-types';
import * as builtInText from '@/lib/ticket-form/built-in-text';
import * as dates from '@/lib/dates';
import * as departmentGroups from '@/lib/department-groups';
import * as ticketDisplay from '@/lib/ticket-display';
import * as ticketHistory from '@/lib/ticket-history';
import * as ticketLevels from '@/lib/ticket-levels';
import * as ticketStatuses from '@/lib/ticket-statuses';
import * as richText from '@/lib/rich-text';
import * as previewKinds from '@/lib/attachment-preview-kind';

/** Real modules without React or network dependencies, for the harnesses that compile one component and stub the rest. */
export const pureModules: Record<string, unknown> = {
    '@/components/admin/category-types': categoryTypes,
    '@/lib/dates': dates,
    '@/lib/department-groups': departmentGroups,
    '@/lib/ticket-display': ticketDisplay,
    '@/lib/ticket-form/built-in-text': builtInText,
    '@/lib/ticket-history': ticketHistory,
    '@/lib/ticket-levels': ticketLevels,
    '@/lib/ticket-statuses': ticketStatuses,
    '@/components/providers/status-mode-provider': { useStatusMode: () => ({ mode: 'classic', setMode: () => undefined }) },
    '@/lib/rich-text': richText,
    '@/lib/attachment-preview-kind': previewKinds,
};
