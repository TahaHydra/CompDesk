import type { TicketStatus } from '@prisma/client';
import { z } from 'zod';
import { STATUS_CHOICES, statusChoice, type StatusMode } from '@/lib/ticket-statuses';
import { canTransition } from '@/lib/utils';

export const INACTIVITY_SETTING = 'ticket_inactivity_rules';

const status = z.enum(['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT', 'RESOLVED', 'CLOSED']);
export const inactivityRules = z.array(z.object({
    from: status.or(z.literal('ALL')),
    to: status,
    delay: z.number().int().min(1).max(3650),
    unit: z.enum(['hours', 'days']),
    enabled: z.boolean(),
}).strict()).max(7);
export type InactivityRule = z.infer<typeof inactivityRules>[number];

const config = z.object({ actorId: z.string().min(1), mode: z.enum(['classic', 'standard']), rules: inactivityRules });

export function readInactivitySettings(value?: string) {
    if (!value) return null;
    try { return config.parse(JSON.parse(value)); } catch { return null; }
}

export function destinations(from: InactivityRule['from'], mode: StatusMode) {
    return STATUS_CHOICES[mode].filter((target): target is InactivityRule['to'] =>
        target !== 'WITHDRAWN' && (from === 'ALL' || canTransition(from, target, 'SUPER_ADMIN', mode)));
}

// One explicit rule per status overrides the general rule, even before its delay expires.
export function ruleFor(status: TicketStatus, rules: InactivityRule[], mode: StatusMode) {
    const source = statusChoice(status, mode);
    const rule = rules.find((r) => r.enabled && r.from === source) ?? rules.find((r) => r.enabled && r.from === 'ALL');
    if (!rule || source === rule.to || !canTransition(status, rule.to, 'SUPER_ADMIN', mode)) return;
    return rule;
}

export function ruleError(rules: InactivityRule[], mode: StatusMode) {
    if (!inactivityRules.safeParse(rules).success) return 'Enter a whole number from 1 to 3650.';
    const sources = new Set<string>();
    for (const rule of rules) {
        if ((rule.from !== 'ALL' && !STATUS_CHOICES[mode].includes(rule.from)) || !destinations(rule.from, mode).includes(rule.to)) {
            return 'Choose a valid status change.';
        }
        if (sources.has(rule.from)) return 'Use each starting status only once.';
        sources.add(rule.from);
    }
    for (const start of STATUS_CHOICES[mode]) {
        const visited = new Set<TicketStatus>();
        let current: TicketStatus | undefined = start;
        while (current) {
            if (visited.has(current)) return 'These rules would repeatedly change the same ticket. Remove the loop.';
            visited.add(current);
            current = ruleFor(current, rules, mode)?.to;
        }
    }
    return null;
}
