'use client';

import { useId } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UsersRound } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/use-toast';

export interface MyTeams {
    /** Whether a team lets this person see colleagues' tickets. */
    seesTickets: boolean;
    teams: Array<{ id: string; name: string; sharing: 'ALWAYS' | 'DEFAULT_ON' | 'DEFAULT_OFF'; readers: string[] }>;
}

/** The teams of the signed-in requester, for one department. Empty for staff and while teams are off. */
export function useMyTeams(enabled: boolean, queueId = '') {
    return useQuery<MyTeams>({
        queryKey: ['teams', 'mine', queueId], enabled,
        queryFn: async () => {
            const response = await fetch(`/api/teams/mine?queueId=${encodeURIComponent(queueId)}`);
            if (!response.ok) throw new Error('Teams could not be saved or loaded');
            return response.json();
        },
    });
}

function Readers({ names }: { names: string[] }) {
    const { t } = useLanguage();
    return <>{names.length ? t('Seen by {names}', { names: names.join(', ') }) : t('Nobody in this team sees shared tickets yet.')}</>;
}

/** The teams ticked before the requester changes anything. */
export const defaultSharing = (teams: MyTeams['teams']) => teams.filter((team) => team.sharing !== 'DEFAULT_OFF').map((team) => team.id);

/** Who will see a new ticket besides support. */
export function NewTicketSharing({ teams, selected, onChange }: { teams: MyTeams['teams']; selected: string[]; onChange: (ids: string[]) => void }) {
    const { t } = useLanguage();
    if (!teams.length) return null;
    return (
        <fieldset className="space-y-2 rounded-lg border p-4">
            <legend className="flex items-center gap-2 px-1 text-sm font-semibold"><UsersRound className="h-4 w-4 text-primary" aria-hidden="true" />{t('Who can see this ticket?')}</legend>
            <p className="text-sm text-muted-foreground">{t('You and support always can. You can also share it with:')}</p>
            {teams.map((team) => {
                const always = team.sharing === 'ALWAYS';
                return (
                    <label key={team.id} className="flex cursor-pointer items-start gap-2.5 text-sm">
                        <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary" checked={always || selected.includes(team.id)} disabled={always}
                            onChange={(event) => onChange(event.target.checked ? [...selected, team.id] : selected.filter((id) => id !== team.id))} />
                        <span><span className="font-medium">{team.name}</span><span className="block text-xs text-muted-foreground"><Readers names={team.readers} />{always ? <> · {t('Always shared with this team')}</> : null}</span></span>
                    </label>
                );
            })}
        </fieldset>
    );
}

export interface TicketTeam { id: string; name: string; shared: boolean; canChange: boolean; readers?: string[] }

/** The teams of a ticket in its Details panel. Its requester shares it or stops; everyone else reads the names. */
export function TicketTeams({ ticketId, teams, isRequester }: { ticketId: string; teams: TicketTeam[]; isRequester: boolean }) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const id = useId();
    const share = useMutation({
        mutationFn: async (body: { teamId: string; shared: boolean }) => {
            const response = await fetch(`/api/tickets/${ticketId}/teams`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            if (!response.ok) throw new Error((await response.json()).error || 'Request failed');
        },
        onSuccess: async (_data, { shared }) => {
            await queryClient.invalidateQueries({ queryKey: ['ticket', ticketId] });
            toast({ title: t(shared ? 'Ticket shared with the team' : 'Ticket no longer shared') });
        },
        onError: (error: Error) => toast({ title: t('Sharing could not be changed'), description: t(error.message), variant: 'destructive' }),
    });
    if (!teams.length) return null;
    if (!isRequester) {
        return (
            <div className="flex justify-between gap-4 text-sm">
                <span className="shrink-0 text-muted-foreground">{t('Shared with')}</span>
                <span className="min-w-0 text-right font-medium">{teams.map((team) => team.name).join(', ')}</span>
            </div>
        );
    }
    return (
        <div className="space-y-2 rounded-md bg-muted/40 p-3 text-sm">
            <p className="flex items-center gap-2 font-medium"><UsersRound className="h-4 w-4 text-primary" aria-hidden="true" />{t('Share with your team')}</p>
            {teams.map((team) => (
                <div key={team.id} className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <Label htmlFor={`${id}-${team.id}`} className="font-normal">{team.name}</Label>
                        <p className="text-xs text-muted-foreground">{team.shared ? <Readers names={team.readers ?? []} /> : t('Only you and support see this ticket.')}{team.canChange ? null : <> · {t('Always shared with this team')}</>}</p>
                    </div>
                    <Switch id={`${id}-${team.id}`} checked={team.shared} disabled={!team.canChange || share.isPending} onCheckedChange={(shared) => share.mutate({ teamId: team.id, shared })} />
                </div>
            ))}
        </div>
    );
}
