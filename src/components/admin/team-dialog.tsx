'use client';

import { useEffect, useId, useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Search, X } from 'lucide-react';
import { useLanguage } from '@/components/providers/language-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { MULTI_SELECT_OPEN_ATTRIBUTE, MultiSelect } from '@/components/ui/multi-select';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { groupByOrganization, type OrganizedDepartment } from '@/lib/department-groups';

type Access = 'OWN' | 'READ' | 'REPLY';
type Sharing = 'ALWAYS' | 'DEFAULT_ON' | 'DEFAULT_OFF';
interface Person { id: string; name: string; email: string; isActive: boolean }
interface Member { access: Access; user: Person }
export interface Team {
    id: string;
    name: string;
    sharing: Sharing;
    version: number;
    members: Member[];
    departments: Array<{ use: 'SHARED_TICKETS' | 'OPEN_TICKETS'; queue: { id: string; name: string } }>;
}
export interface TeamPlace extends OrganizedDepartment { isActive: boolean; isPublic: boolean }

const ACCESS: Array<{ value: Access; label: string }> = [
    { value: 'OWN', label: 'Own tickets only' },
    { value: 'READ', label: 'Sees them' },
    { value: 'REPLY', label: 'Sees and replies' },
];
export const SHARING: Array<{ value: Sharing; label: string; hint: string }> = [
    { value: 'DEFAULT_ON', label: 'Shared, unless the requester unticks it', hint: 'The box is ticked when someone opens a ticket. They can keep a sensitive request to themselves.' },
    { value: 'ALWAYS', label: 'Always shared', hint: 'Requesters are told, but cannot keep a ticket private in these departments.' },
    { value: 'DEFAULT_OFF', label: 'Only when the requester ticks it', hint: 'Every ticket stays private until its requester decides to share it.' },
];

/** Creates or edits a team: who is in it, what each person may do, and for which departments. */
export function TeamDialog({ team, places, onClose }: { team: Team | null; places: TeamPlace[]; onClose: () => void }) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const formId = useId();
    const using = (use: string) => (team?.departments ?? []).filter((department) => department.use === use).map(({ queue }) => queue.id);
    const [name, setName] = useState(team?.name ?? '');
    const [sharing, setSharing] = useState<Sharing>(team?.sharing ?? 'DEFAULT_ON');
    const [members, setMembers] = useState<Member[]>(team?.members ?? []);
    const [sharedIds, setSharedIds] = useState(using('SHARED_TICKETS'));
    const [openIds, setOpenIds] = useState(using('OPEN_TICKETS'));
    const [shareExisting, setShareExisting] = useState(false);

    const save = useMutation({
        mutationFn: async () => {
            const response = await fetch('/api/teams', {
                method: team ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...(team ? { id: team.id, version: team.version } : {}), name, sharing, shareExisting,
                    members: members.map(({ access, user }) => ({ userId: user.id, access })), sharedDepartmentIds: sharedIds, openDepartmentIds: openIds,
                }),
            });
            const payload = await response.json();
            if (!response.ok) throw new Error(payload.error || 'Request failed');
        },
        onSuccess: async () => {
            await queryClient.invalidateQueries({ queryKey: ['teams'] });
            toast({ title: t(team ? 'Team updated' : 'Team created') });
            onClose();
        },
        onError: (error: Error) => toast({ title: t('Team could not be saved'), description: t(error.message), variant: 'destructive' }),
    });

    const groups = groupByOrganization(places);
    const headings = groups.filter((group) => group.name).map((group) => ({ id: group.id, label: group.name! }));
    const options = (list: TeamPlace[]) => list.map((place) => ({ value: place.id, label: place.name, group: place.organization?.id }));
    const inUse = (ids: string[]) => (place: TeamPlace) => place.isActive || ids.includes(place.id);
    const readers = members.filter(({ access }) => access !== 'OWN').map(({ user }) => user.name);

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
            <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto"
                onEscapeKeyDown={(event) => { if (document.querySelector(`[${MULTI_SELECT_OPEN_ATTRIBUTE}]`)) event.preventDefault(); }}>
                <DialogHeader>
                    <DialogTitle>{t(team ? 'Edit team' : 'Create team')}</DialogTitle>
                    <DialogDescription>{t('Members never become agents: they cannot close, edit or assign a colleague’s ticket, or read internal notes.')}</DialogDescription>
                </DialogHeader>
                <div className="space-y-6">
                    <div className="space-y-2"><Label htmlFor={`${formId}-name`}>{t('Name')}</Label><Input id={`${formId}-name`} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} /></div>

                    <section className="space-y-2">
                        <div>
                            <h3 className="text-sm font-medium">{t('Members and what they may do with each other’s tickets')}</h3>
                        </div>
                        <AddPeople taken={members.map(({ user }) => user.id)} onAdd={(user) => setMembers((current) => [...current, { user, access: 'OWN' }])} />
                        {members.length ? (
                            <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
                                {members.map(({ user, access }) => (
                                    <li key={user.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                                        <div className="min-w-0 flex-1 basis-40">
                                            <p className="flex items-center gap-2 truncate text-sm font-medium"><span className="truncate">{user.name}</span>{user.isActive ? null : <Badge variant="inactive">{t('Disabled')}</Badge>}</p>
                                            <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                                        </div>
                                        <Select value={access} onValueChange={(value) => setMembers((current) => current.map((member) => member.user.id === user.id ? { ...member, access: value as Access } : member))}>
                                            <SelectTrigger className="h-9 w-52" aria-label={t('Right of {name}', { name: user.name })}><SelectValue /></SelectTrigger>
                                            <SelectContent>{ACCESS.map((item) => <SelectItem key={item.value} value={item.value}>{t(item.label)}</SelectItem>)}</SelectContent>
                                        </Select>
                                        <Button type="button" variant="ghost" size="icon" className="h-9 w-9" aria-label={t('Remove {name}', { name: user.name })} onClick={() => setMembers((current) => current.filter((member) => member.user.id !== user.id))}><X className="h-4 w-4" aria-hidden="true" /></Button>
                                    </li>
                                ))}
                            </ul>
                        ) : null}
                    </section>

                    <section className="space-y-4 border-t pt-5">
                        <div className="space-y-2">
                            <Label htmlFor={`${formId}-shared`}>{t('Departments whose tickets are shared')}</Label>
                            <MultiSelect id={`${formId}-shared`} selected={sharedIds} onChange={setSharedIds} options={options(places.filter(inUse(sharedIds)))} groups={headings}
                                placeholder={t('Choose departments')} searchPlaceholder={t('Search departments…')} />
                            <p className="text-xs text-muted-foreground">{t('Leave out departments with personal requests, such as human resources. Their tickets then stay private.')}</p>
                        </div>
                        <div className="space-y-2">
                            <Label htmlFor={`${formId}-sharing`}>{t('New tickets in these departments')}</Label>
                            <Select value={sharing} onValueChange={(value) => setSharing(value as Sharing)}>
                                <SelectTrigger id={`${formId}-sharing`}><SelectValue /></SelectTrigger>
                                <SelectContent>{SHARING.map((item) => <SelectItem key={item.value} value={item.value}>{t(item.label)}</SelectItem>)}</SelectContent>
                            </Select>
                            <p className="text-xs text-muted-foreground">{t(SHARING.find((item) => item.value === sharing)!.hint)}</p>
                        </div>
                        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
                            <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-primary" checked={shareExisting} onChange={(event) => setShareExisting(event.target.checked)} />
                            <span>{t('Also share the tickets members opened earlier')}<span className="block text-xs text-muted-foreground">{t('Done once, when you save. Tickets their requester kept private stay private.')}</span></span>
                        </label>
                    </section>

                    <section className="space-y-2 border-t pt-5">
                        <Label htmlFor={`${formId}-open`}>{t('Private departments where members can open tickets')}</Label>
                        <MultiSelect id={`${formId}-open`} selected={openIds} onChange={setOpenIds} options={options(places.filter((place) => !place.isPublic || openIds.includes(place.id)).filter(inUse(openIds)))} groups={headings}
                            placeholder={t('None')} searchPlaceholder={t('Search departments…')} emptyText={t('Every department is public.')} />
                        <p className="text-xs text-muted-foreground">{t('Gives the whole team the form of a private department. It does not share its tickets.')}</p>
                    </section>
                </div>
                <p role="status" className="rounded-md bg-muted px-3 py-2 text-sm">
                    {readers.length && sharedIds.length ? t('{names} can see the tickets shared with this team.', { names: readers.length > 3 ? `${readers.slice(0, 3).join(', ')} +${readers.length - 3}` : readers.join(', ') }) : t('Nobody sees a colleague’s tickets yet. Give someone a right and choose a department.')}
                </p>
                <DialogFooter className="gap-2">
                    <Button variant="outline" onClick={onClose}>{t('Cancel')}</Button>
                    <Button disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>{t(team ? 'Save team' : 'Create team')}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/** Finds requesters by name or email. The list stays open, so several people can be added in a row. */
function AddPeople({ taken, onAdd }: { taken: string[]; onAdd: (person: Person) => void }) {
    const { t } = useLanguage();
    const [input, setInput] = useState('');
    const [query, setQuery] = useState('');
    useEffect(() => { const timer = window.setTimeout(() => setQuery(input.trim()), 250); return () => window.clearTimeout(timer); }, [input]);
    const found = useQuery<Person[]>({
        queryKey: ['teams', 'people', query], enabled: query.length > 0, placeholderData: keepPreviousData,
        queryFn: async () => {
            const response = await fetch(`/api/teams/people?q=${encodeURIComponent(query)}`);
            const payload = await response.json();
            if (!response.ok || !Array.isArray(payload)) throw new Error(payload.error || 'Failed to search users');
            return payload;
        },
    });
    const people = (found.data ?? []).filter((person) => !taken.includes(person.id));
    return (
        <div>
            <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input type="search" value={input} maxLength={100} className="pl-9" aria-label={t('Add people')} placeholder={t('Add a requester by name or email…')} onChange={(event) => setInput(event.target.value)} />
            </div>
            {input.trim() && query ? (
                <div className="mt-1 max-h-48 overflow-y-auto rounded-md border p-1" aria-live="polite">
                    {found.error ? <p role="alert" className="px-2 py-2 text-sm text-destructive">{t(found.error.message)}</p> : null}
                    {people.map((person) => (
                        <button key={person.id} type="button" onClick={() => onAdd(person)} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                            <Plus className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                            <span className="min-w-0 truncate"><span className="font-medium">{person.name}</span> <span className="text-muted-foreground">{person.email}</span></span>
                        </button>
                    ))}
                    {found.data && !people.length ? <p className="px-2 py-2 text-sm text-muted-foreground">{t('No other active requester matches. Agents see tickets through their departments.')}</p> : null}
                </div>
            ) : null}
        </div>
    );
}
