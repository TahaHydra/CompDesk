import { Role, TicketStatus } from '@prisma/client';
import { formatTicketValue } from '@/lib/ticket-display';
import { translate } from '@/lib/i18n';
import { ticketHistoryText } from '@/lib/ticket-history';
import { canReopen, parseStatusMode, STATUS_CHOICES, statusChoice, statusFilter } from '@/lib/ticket-statuses';
import { canTransition, getAllowedTransitions } from '@/lib/utils';
import { parseStatusColors, statusTone } from '@/lib/ticket-status-colors';
import { statusAccent } from '@/components/tickets/status-accent';

test('status accents distinguish work in progress and preserve both legacy pending choices', () => {
    expect(statusAccent('NEW', 'standard', {})).toBe('text-green-500');
    expect(statusAccent('OPEN', 'standard', {})).toBe('text-sky-500');
    const palette = parseStatusColors('{"OPEN":"red","PENDING_AGENT":"pink","PENDING_USER":"violet"}');
    expect(statusAccent('OPEN', 'standard', palette)).toBe('text-red-500');
    expect(statusTone('PENDING_AGENT', 'standard', palette)).toBe('violet');
    expect(statusTone('PENDING_AGENT', 'classic', palette)).toBe('pink');
    expect(parseStatusColors('{"OPEN":"invalid"}')).toEqual({});
});

const STAFF = [Role.AGENT, Role.ADMIN, Role.SUPER_ADMIN];

describe('an installation that never chose its statuses', () => {
    it('keeps the earlier ones', () => {
        for (const value of [undefined, null, '', 'unknown']) expect(parseStatusMode(value)).toBe('classic');
        expect(STATUS_CHOICES.classic.map((status) => formatTicketValue(status, 'fr'))).toEqual(['Nouveau', 'Ouvert', 'En attente de l’utilisateur', 'En attente de l’agent', 'Résolu', 'Fermé']);
        expect(STATUS_CHOICES.classic.map((status) => formatTicketValue(status, 'en'))).toEqual(['New', 'Open', 'Pending User', 'Pending Agent', 'Resolved', 'Closed']);
    });

    it('keeps the earlier rules', () => {
        expect(canTransition(TicketStatus.RESOLVED, TicketStatus.OPEN, Role.USER)).toBe(false);
        expect(canTransition(TicketStatus.CLOSED, TicketStatus.OPEN, Role.AGENT)).toBe(false);
        expect(canTransition(TicketStatus.NEW, TicketStatus.RESOLVED, Role.AGENT)).toBe(false);
        expect(canTransition(TicketStatus.CLOSED, TicketStatus.OPEN, Role.ADMIN)).toBe(true);
        for (const status of Object.values(TicketStatus)) for (const staff of [true, false]) expect(canReopen(status, staff, 'classic')).toBe(false);
        expect(statusChoice('PENDING_AGENT', 'classic')).toBe('PENDING_AGENT');
        expect(statusFilter('PENDING_USER', 'classic')).toBe('PENDING_USER');
    });
});

describe('the five standard statuses', () => {
    it('are named in English and French', () => {
        expect(STATUS_CHOICES.standard.map((status) => formatTicketValue(status, 'fr', 'standard'))).toEqual(['Nouveau', 'En cours (Attribué)', 'En attente', 'Résolu', 'Clos']);
        expect(STATUS_CHOICES.standard.map((status) => formatTicketValue(status, 'en', 'standard'))).toEqual(['New', 'In progress (assigned)', 'Pending', 'Resolved', 'Closed']);
        const t = (key: string, values?: Record<string, string | number>) => translate('fr', key, values);
        expect(ticketHistoryText({ type: 'STATUS_CHANGE', content: 'Status changed from NEW to OPEN' }, 'fr', t, 'standard')).toBe('Statut modifié : Nouveau → En cours (Attribué)');
    });

    it('show tickets that wait for an agent or a user as pending', () => {
        expect(formatTicketValue('PENDING_AGENT', 'fr', 'standard')).toBe('En attente');
        expect(statusChoice('PENDING_AGENT', 'standard')).toBe('PENDING_USER');
        expect(['PENDING_USER', 'PENDING_AGENT', 'OPEN'].map((status) => statusFilter(status, 'standard'))).toEqual(['pending', 'pending', 'OPEN']);
    });

    it('let staff choose any of them, so the list never offers a refused choice', () => {
        for (const role of STAFF) for (const from of STATUS_CHOICES.standard) for (const to of STATUS_CHOICES.standard) {
            if (from !== to) expect(canTransition(from, to, role, 'standard')).toBe(true);
        }
    });

    it('let everyone reopen a resolved ticket, and only staff a closed one', () => {
        for (const role of Object.values(Role)) expect(canTransition(TicketStatus.RESOLVED, TicketStatus.OPEN, role, 'standard')).toBe(true);
        expect(getAllowedTransitions(TicketStatus.CLOSED, Role.USER, 'standard')).toEqual([]);
        expect([canReopen('RESOLVED', false, 'standard'), canReopen('CLOSED', false, 'standard'), canReopen('CLOSED', true, 'standard'), canReopen('OPEN', true, 'standard')]).toEqual([true, false, true, false]);
    });

    it('never bring back a withdrawn ticket', () => {
        for (const role of Object.values(Role)) expect(getAllowedTransitions(TicketStatus.WITHDRAWN, role, 'standard')).toEqual([]);
        for (const role of STAFF) expect(canTransition(TicketStatus.OPEN, TicketStatus.WITHDRAWN, role, 'standard')).toBe(false);
    });
});
