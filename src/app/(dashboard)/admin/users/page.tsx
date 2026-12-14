'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/components/ui/use-toast';
import { PageHeader } from '@/components/layout/page-header';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Shield, Plus, Search, Copy, Check, RotateCcw, Trash2, Pencil, UserPlus, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuCheckboxItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useEffect, useState } from 'react';
import { ListPagination } from '@/components/ui/list-pagination';
import { useSession } from 'next-auth/react';
import { copyText } from '@/lib/browser-clipboard';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import { RequestAccessMenu } from '@/components/admin/request-access-menu';
import { useLanguage } from '@/components/providers/language-provider';
import { activationLabel } from '@/lib/i18n';
import { formatRole } from '@/lib/ticket-display';

export default function AdminUsersPage() {
    const { toast } = useToast();
    const { t, language } = useLanguage();
    const { data: session } = useSession();
    const isSuperAdmin = session?.user?.role === 'SUPER_ADMIN';
    const roleOptions = isSuperAdmin ? ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] : ['USER', 'AGENT', 'ADMIN'];
    const queryClient = useQueryClient();
    const [searchQuery, setSearchQuery] = useState('');
    const [paging, setPaging] = useState({ page: 1, limit: 25, q: '' });
    const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('all');
    const [department, setDepartment] = useState('all');
    const [selected, setSelected] = useState<string[]>([]);
    const [bulkConfirm, setBulkConfirm] = useState<{ isActive: boolean; mode: 'ids' | 'filter'; count: number } | null>(null);
    // A selection only applies to the rows currently shown.
    useEffect(() => { setSelected([]); }, [paging, status, department]);
    useEffect(() => {
        if (paging.q === searchQuery.trim()) return;
        const timer = setTimeout(() => setPaging((prev) => ({ ...prev, q: searchQuery.trim(), page: 1 })), 250);
        return () => clearTimeout(timer);
    }, [paging.q, searchQuery]);
    const [createOpen, setCreateOpen] = useState(false);
    const [editUser, setEditUser] = useState<any>(null);
    const [deleteUser, setDeleteUser] = useState<any>(null);
    const [generatedPassword, setGeneratedPassword] = useState('');
    const [passwordCopied, setPasswordCopied] = useState(false);

    // Create form state
    const [newName, setNewName] = useState('');
    const [newEmail, setNewEmail] = useState('');
    const [newRole, setNewRole] = useState('USER');

    // Edit form state
    const [editName, setEditName] = useState('');
    const [editJobTitle, setEditJobTitle] = useState('');
    const [editEmail, setEditEmail] = useState('');
    const [editRole, setEditRole] = useState('');
    const [editActive, setEditActive] = useState(true);

    const { data: directory, isLoading, isFetching, error: usersError, refetch: retryUsers } = useQuery({
        queryKey: ['users', 'management', session?.user.id, paging, status],
        enabled: isSuperAdmin,
        gcTime: 0,
        queryFn: async ({ signal }) => {
            const params = new URLSearchParams({ page: String(paging.page), limit: String(paging.limit), q: paging.q, status, department });
            const res = await fetch('/api/users?' + params, { signal, cache: 'no-store' });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || 'Failed to load users');
            if (!Array.isArray(payload.users) || !Number.isInteger(payload.total)) throw new Error('The server returned an invalid user list');
            return payload;
        },
    });

    const { data: queues, error: queuesError, refetch: retryQueues } = useQuery({
        queryKey: ['queues', 'user-management', 'include-inactive'],
        queryFn: async () => {
            const res = await fetch('/api/queues?includeInactive=true');
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || 'Failed to load departments');
            if (!Array.isArray(payload)) throw new Error('The server returned an invalid department list');
            return payload;
        },
    });

    const createUser = useMutation({
        mutationFn: async () => {
            const res = await fetch('/api/users', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: newName, email: newEmail, role: newRole }),
            });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error); }
            return res.json();
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['users'] });
            setCreateOpen(false);
            setNewName(''); setNewEmail(''); setNewRole('USER');
            setGeneratedPassword(data.generatedPassword);
            toast({ title: t("User created successfully") });
        },
        onError: (err: Error) => toast({ title: t("Error"), description: t(err.message), variant: 'destructive' }),
    });

    const updateUser = useMutation({
        mutationFn: async (data: any) => {
            const res = await fetch('/api/users', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data),
            });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error); }
            return res.json();
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['users'] });
            if (data.generatedPassword) {
                setGeneratedPassword(data.generatedPassword);
            }
            setEditUser(null);
            toast({ title: t("User updated") });
        },
        onError: (err: Error) => toast({ title: t("Error"), description: t(err.message), variant: 'destructive' }),
    });

    const deleteUserMutation = useMutation({
        mutationFn: async (id: string) => {
            const res = await fetch(`/api/users?id=${id}`, { method: 'DELETE' });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error); }
            return res.json();
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['users'] });
            setDeleteUser(null);
            toast({ title: t("User deactivated"), description: t(data.message) });
        },
        onError: (err: Error) => toast({ title: t("Error"), description: t(err.message), variant: 'destructive' }),
    });

    const bulkActivation = useMutation({
        mutationFn: async ({ isActive, mode }: { isActive: boolean; mode: 'ids' | 'filter' }) => {
            const res = await fetch('/api/users/bulk-activation', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(mode === 'ids' ? { isActive, ids: selected } : { isActive, filter: { q: paging.q, status, department } }),
            });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || t('Request failed'));
            return { ...payload, isActive } as { updated: number; skippedPlaceholderEmail: number; skippedSelf: number; isActive: boolean };
        },
        onSuccess: (data) => {
            queryClient.invalidateQueries({ queryKey: ['users'] });
            setSelected([]);
            setBulkConfirm(null);
            const notes = [
                data.skippedPlaceholderEmail ? t(data.skippedPlaceholderEmail === 1 ? '{count} account skipped because it has a placeholder email address.' : '{count} accounts skipped because they have a placeholder email address.', { count: data.skippedPlaceholderEmail }) : '',
                data.skippedSelf ? t('Your own account was left enabled.') : '',
            ].filter(Boolean).join(' ');
            toast({
                title: data.isActive
                    ? t(data.updated === 1 ? '{count} account enabled' : '{count} accounts enabled', { count: data.updated })
                    : t(data.updated === 1 ? '{count} account disabled' : '{count} accounts disabled', { count: data.updated }),
                description: notes || undefined,
            });
        },
        onError: (err: Error) => { setBulkConfirm(null); toast({ title: t('Error'), description: t(err.message), variant: 'destructive' }); },
    });

    const resetPassword = useMutation({
        mutationFn: async (userId: string) => {
            const res = await fetch('/api/users', {
                method: 'PATCH', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userId, resetPassword: true }),
            });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error); }
            return res.json();
        },
        onSuccess: (data) => {
            if (data.generatedPassword) setGeneratedPassword(data.generatedPassword);
            toast({ title: t("Password reset successfully") });
        },
        onError: (err: Error) => toast({ title: t('Error'), description: t(err.message), variant: 'destructive' }),
    });

    const copyPassword = async () => {
        const copied = await copyText(generatedPassword);
        setPasswordCopied(copied);
        if (copied) setTimeout(() => setPasswordCopied(false), 2000);
        else toast({ title: t("Copy unavailable"), description: t('Select the displayed password and copy it manually.'), variant: 'destructive' });
    };

    const total = directory?.total ?? 0;
    useEffect(() => {
        const last = Math.max(1, Math.ceil(total / paging.limit));
        if (directory && paging.page > last) setPaging((old) => ({ ...old, page: last }));
    }, [directory, total, paging.page, paging.limit]);

    const openEditDialog = (u: any) => {
        setEditUser(u);
        setEditName(u.name);
        setEditJobTitle(u.jobTitle ?? '');
        setEditEmail(u.email);
        setEditRole(u.role);
        setEditActive(u.isActive);
    };

    const roleBadge = (role: string) => {
        const colors: Record<string, string> = {
            SUPER_ADMIN: 'bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400',
            ADMIN: 'bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-400',
            AGENT: 'bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-400',
            USER: 'bg-gray-100 text-gray-800 dark:bg-gray-800/30 dark:text-gray-400',
        };
        return <Badge className={`text-xs font-medium ${colors[role] || ''}`}>{formatRole(role, language)}</Badge>;
    };

    const readError = usersError || queuesError;

    return (
        <div className="space-y-6">
            {readError ? <div role="alert" className="rounded-lg border border-destructive/30 p-4 text-destructive">{readError instanceof Error ? t(readError.message) : t('Request failed')}<Button variant="outline" className="ml-3" onClick={() => { void retryUsers(); void retryQueues(); }}>{t('Try again')}</Button></div> : null}
            <PageHeader
                icon={Shield}
                title={t("User Management")}
                description={t('{count} users · Create, edit, and manage user accounts', { count: total })}
            >
                <Button onClick={() => setCreateOpen(true)} className="gap-2">
                    <UserPlus className="h-4 w-4" /> {t("Create User")} </Button>
            </PageHeader>

            {/* Search and status */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div className="relative w-full max-w-md">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                        placeholder={t("Search by name or email...")}
                        value={searchQuery}
                        maxLength={100}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        className="pl-9"
                    />
                </div>
                <Select value={status} onValueChange={(value) => { setStatus(value as typeof status); setPaging((prev) => ({ ...prev, page: 1 })); }}>
                    <SelectTrigger className="w-full sm:w-[180px]" aria-label={t('Account status')}><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">{t('All accounts')}</SelectItem>
                        <SelectItem value="active">{t('Enabled accounts')}</SelectItem>
                        <SelectItem value="inactive">{t('Disabled accounts')}</SelectItem>
                    </SelectContent>
                </Select>
                <Select value={department} onValueChange={(value) => { setDepartment(value); setPaging((prev) => ({ ...prev, page: 1 })); }}>
                    <SelectTrigger className="w-full sm:w-[220px]" aria-label={t('Filter by department')}><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">{t('All departments')}</SelectItem>
                        <SelectItem value="none">{t('Without a department')}</SelectItem>
                        {(queues ?? []).map((q: any) => <SelectItem key={q.id} value={q.id}>{q.name}</SelectItem>)}
                    </SelectContent>
                </Select>
            </div>

            {/* Bulk activation */}
            {isSuperAdmin && total > 0 ? (() => {
                const pageIds: string[] = (directory?.users ?? []).filter((u: any) => u.id !== session?.user?.id).map((u: any) => u.id);
                const allOnPage = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
                return (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 px-3 py-2 text-sm">
                        <label className="flex items-center gap-2 font-medium">
                            <input type="checkbox" className="h-4 w-4 accent-primary" checked={allOnPage} disabled={!pageIds.length}
                                onChange={(e) => setSelected(e.target.checked ? pageIds : [])} />
                            {selected.length ? t('{count} selected', { count: selected.length }) : t('Select this page')}
                        </label>
                        {selected.length ? (
                            <>
                                <Button size="sm" variant="outline" className="h-8" disabled={bulkActivation.isPending} onClick={() => setBulkConfirm({ isActive: true, mode: 'ids', count: selected.length })}>{t('Enable')}</Button>
                                <Button size="sm" variant="outline" className="h-8" disabled={bulkActivation.isPending} onClick={() => setBulkConfirm({ isActive: false, mode: 'ids', count: selected.length })}>{t('Disable')}</Button>
                                <Button size="sm" variant="ghost" className="h-8" onClick={() => setSelected([])}>{t('Clear selection')}</Button>
                            </>
                        ) : null}
                        {status === 'inactive' ? (
                            <Button size="sm" className="h-8 sm:ml-auto" disabled={bulkActivation.isPending} onClick={() => setBulkConfirm({ isActive: true, mode: 'filter', count: total })}>
                                {t(paging.q || department !== 'all' ? 'Enable all {count} matching accounts' : 'Enable all {count} disabled accounts', { count: total })}
                            </Button>
                        ) : (
                            <span className="text-xs text-muted-foreground sm:ml-auto">{t('Show disabled accounts to enable them all at once.')}</span>
                        )}
                    </div>
                );
            })() : null}

            {isLoading && <div role="status" className="p-8 text-center text-muted-foreground">{t("Loading users...")}</div>}
            {!isLoading && !readError && !total && <p className="text-sm text-muted-foreground">{t('No matches')}</p>}
            <div className="grid grid-cols-1 gap-3">
                {(directory?.users ?? []).map((u: any) => {
                    const canManageUser = isSuperAdmin || u.role !== 'SUPER_ADMIN';
                    const assignedQueueIds: string[] = [...new Set<string>((u.queueMemberships ?? []).filter((m: any) => m.role === 'agent').map((m: any) => m.queueId))];
                    const requestQueueIds: string[] = (u.queueMemberships ?? []).filter((m: any) => m.role === 'requester').map((m: any) => m.queueId);
                    const adminQueueIds: string[] = [...new Set<string>((u.queueMemberships ?? []).filter((m: any) => m.role === 'admin').map((m: any) => m.queueId))];
                    return (
                        <Card key={u.id} className={`border shadow-sm transition-colors ${!u.isActive ? 'border-dashed' : ''}`}>
                            <CardContent className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                {isSuperAdmin ? (
                                    <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" aria-label={t('Select {name}', { name: u.name })}
                                        checked={selected.includes(u.id)} disabled={u.id === session?.user?.id}
                                        onChange={(e) => setSelected((prev) => e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id))} />
                                ) : null}
                                <div className="flex-1 min-w-0">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <p className="font-semibold text-base truncate">{u.name}</p>
                                        {roleBadge(u.role)}
                                        <Badge variant={u.isActive ? 'active' : 'inactive'}>{activationLabel(language, 'account', u.isActive)}</Badge>
                                        <Badge variant="outline" className="text-xs">
                                            {u.loginMethod === 'SSO' ? t("🔐 SSO") : t("🔑 Local")}
                                        </Badge>
                                    </div>
                                    <p className="text-sm text-muted-foreground mt-0.5">{u.email}</p>
                                    {adminQueueIds.length > 0 && <div className="mt-2 text-xs text-muted-foreground">{t('Administrator access')}: {adminQueueIds.map((id) => queues?.find((q: any) => q.id === id)?.name ?? id).join(', ')}</div>}
                                    {u.role === 'USER' && requestQueueIds.length > 0 ? <p className="mt-2 text-xs text-muted-foreground">{t('Private departments')}: {requestQueueIds.map((id) => queues?.find((q: any) => q.id === id)?.name ?? t('Unknown')).join(', ')}</p> : null}
                                    {assignedQueueIds.length > 0 && (
                                        <div className="flex flex-wrap gap-1 mt-2">
                                            {assignedQueueIds.map((qid: string) => {
                                                const qName = queues?.find((q: any) => q.id === qid)?.name || t('Unknown');
                                                return <Badge key={qid} variant="outline" className="text-xs bg-accent">{qName}</Badge>;
                                            })}
                                        </div>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
                                    {/* Quick role change */}
                                    <Select
                                        value={u.role}
                                        disabled={!canManageUser || u.id === session?.user?.id}
                                        onValueChange={(role) => updateUser.mutate({ userId: u.id, role })}
                                    >
                                        <SelectTrigger aria-label={t('Role of {name}', { name: u.name })} className="h-8 w-[200px] text-xs">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {roleOptions.map((r) => (
                                                <SelectItem key={r} value={r}>{formatRole(r, language)}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>

                                    {/* Department assignment (for agents+) */}
                                    {canManageUser && (u.role === 'AGENT' || u.role === 'ADMIN' || u.role === 'SUPER_ADMIN') && (
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <Button variant="outline" size="sm" className="h-8 text-xs">
                                                    {assignedQueueIds.length === 0 ? t("No Dept") : t(assignedQueueIds.length === 1 ? '{count} department' : '{count} departments', { count: assignedQueueIds.length })}
                                                </Button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent className="w-[200px]" align="end">
                                                {(queues ?? []).filter((q: any) => q.isActive !== false || assignedQueueIds.includes(q.id)).map((q: any) => {
                                                    const isAssigned = assignedQueueIds.includes(q.id);
                                                    return (
                                                        <DropdownMenuCheckboxItem
                                                            key={q.id}
                                                            checked={isAssigned}
                                                            disabled={updateUser.isPending}
                                                            onCheckedChange={(checked) => {
                                                                const newIds = checked
                                                                    ? [...new Set([...assignedQueueIds, q.id])]
                                                                    : assignedQueueIds.filter((id: string) => id !== q.id);
                                                                updateUser.mutate({ userId: u.id, queueIds: newIds });
                                                            }}
                                                        >
                                                            {q.name}{q.isActive === false && <Badge variant="inactive" className="ml-2">{t('Inactive')}</Badge>}
                                                        </DropdownMenuCheckboxItem>
                                                    );
                                                })}
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    )}

                                    {canManageUser && u.role === 'USER' ? (
                                        <RequestAccessMenu name={u.name} departments={queues ?? []} granted={requestQueueIds} disabled={updateUser.isPending}
                                            onChange={(ids) => updateUser.mutate({ userId: u.id, requestQueueIds: ids })} />
                                    ) : null}

                                    {/* Action buttons */}
                                    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEditDialog(u)} disabled={!canManageUser} aria-label={t("Edit user")} title={t("Edit user")}>
                                        <Pencil className="h-3.5 w-3.5" />
                                    </Button>
                                    <ConfirmDestructiveAction title={t('Reset password')} description={t('Reset the CompDesk password for {email}? Existing sessions will be revoked. This does not change their Microsoft password.', { email: u.email })} confirmLabel={t('Reset password')} cancelLabel={t('Cancel')} pendingLabel={t('Please wait…')} pending={resetPassword.isPending} disabled={!isSuperAdmin} onConfirm={() => resetPassword.mutate(u.id)} trigger={<Button variant="ghost" size="icon" className="h-8 w-8" disabled={!isSuperAdmin || resetPassword.isPending} aria-label={t('Reset password')} title={!isSuperAdmin ? t('Super Admin privileges required') : t('Reset password')}>
                                        <RotateCcw className="h-3.5 w-3.5" />
                                    </Button>} />
                                    <Button variant="ghost" size="icon" className="h-8 w-8 text-destructive hover:text-destructive" onClick={() => setDeleteUser(u)} disabled={!canManageUser || u.id === session?.user?.id} aria-label={t("Deactivate user")} title={t("Deactivate user")}>
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                </div>
                            </CardContent>
                        </Card>
                    );
                })}
            </div>

            <ListPagination page={paging.page} limit={paging.limit} total={total} busy={isFetching}
                onChange={(page, limit) => setPaging({ ...paging, page, limit })} />

            {/* Create User Dialog */}
            <Dialog open={createOpen} onOpenChange={setCreateOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2"><UserPlus className="h-5 w-5" /> {t("Create New User")}</DialogTitle>
                        <DialogDescription>{t("Create a local account. A secure password will be auto-generated.")}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="space-y-2">
                            <Label>{t("Full Name")}</Label>
                            <Input placeholder={t('Jean Dupont')} value={newName} onChange={(e) => setNewName(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("Email")}</Label>
                            <Input placeholder="user@example.com" type="email" value={newEmail} onChange={(e) => setNewEmail(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("Role")}</Label>
                            <Select value={newRole} onValueChange={setNewRole}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {roleOptions.map((r) => (
                                        <SelectItem key={r} value={r}>{formatRole(r, language)}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setCreateOpen(false)}>{t("Cancel")}</Button>
                        <Button onClick={() => createUser.mutate()} disabled={!newName || !newEmail || createUser.isPending} className="gap-2">
                            <Plus className="h-4 w-4" /> {t("Create")} </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Edit User Dialog */}
            <Dialog open={!!editUser} onOpenChange={() => setEditUser(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2"><Pencil className="h-5 w-5" /> {t("Edit User")}</DialogTitle>
                        <DialogDescription>{t("Modify user details.")}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-2">
                        <div className="space-y-2">
                            <Label>{t("Full Name")}</Label>
                            <Input value={editName} onChange={(e) => setEditName(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("Job title")}</Label>
                            <Input value={editJobTitle} maxLength={80} placeholder={t("Optional")} onChange={(e) => setEditJobTitle(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("Email")}</Label>
                            <Input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} />
                        </div>
                        <div className="space-y-2">
                            <Label>{t("Role")}</Label>
                            <Select value={editRole} onValueChange={setEditRole}>
                                <SelectTrigger><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {roleOptions.map((r) => (
                                        <SelectItem key={r} value={r}>{formatRole(r, language)}</SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                        <div className="flex items-center justify-between p-3 rounded-lg border">
                            <div>
                                <Label htmlFor="account-active">{t("Active Account")}</Label>
                                <p className="text-xs text-muted-foreground">{t("Deactivated users cannot log in")}</p>
                            </div>
                            <Switch id="account-active" variant="activation" checked={editActive} onCheckedChange={setEditActive} />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setEditUser(null)}>{t("Cancel")}</Button>
                        <Button onClick={() => updateUser.mutate({
                            userId: editUser?.id, name: editName, jobTitle: editJobTitle, email: editEmail, role: editRole, isActive: editActive,
                        })} disabled={updateUser.isPending}> {t("Save Changes")} </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Deactivation confirmation */}
            <AlertDialog open={!!deleteUser} onOpenChange={() => setDeleteUser(null)}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle className="flex items-center gap-2">
                            <AlertTriangle className="h-5 w-5 text-destructive" /> {t("Deactivate User")} </AlertDialogTitle>
                        <AlertDialogDescription> {t("Deactivate")} <strong>{deleteUser?.name}</strong> ({deleteUser?.email}{t(")? Their history will be retained, existing sessions will be revoked, and the account can be reactivated later.")} </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                            disabled={deleteUserMutation.isPending}
                            onClick={() => deleteUserMutation.mutate(deleteUser?.id)}
                        >
                            {deleteUserMutation.isPending ? t("Deactivating…") : t("Yes, deactivate")}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            {/* Bulk activation confirmation */}
            <AlertDialog open={!!bulkConfirm} onOpenChange={(open) => { if (!open && !bulkActivation.isPending) setBulkConfirm(null); }}>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>
                            {bulkConfirm?.isActive
                                ? t(bulkConfirm.count === 1 ? 'Enable {count} account?' : 'Enable {count} accounts?', { count: bulkConfirm.count })
                                : t(bulkConfirm?.count === 1 ? 'Disable {count} account?' : 'Disable {count} accounts?', { count: bulkConfirm?.count ?? 0 })}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                            {bulkConfirm?.isActive
                                ? t('Enabled people can sign in with single sign-on or a CompDesk password. Accounts with a placeholder email address ending in .invalid are skipped until you correct the address.')
                                : t('Disabled people are signed out and cannot sign in. Their history is kept. Your own account is never disabled.')}
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel disabled={bulkActivation.isPending}>{t('Cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                            className={bulkConfirm?.isActive ? undefined : 'bg-destructive text-destructive-foreground hover:bg-destructive/90'}
                            disabled={bulkActivation.isPending}
                            onClick={(e) => { e.preventDefault(); if (bulkConfirm) bulkActivation.mutate({ isActive: bulkConfirm.isActive, mode: bulkConfirm.mode }); }}
                        >
                            {bulkActivation.isPending ? t('Please wait…') : bulkConfirm?.isActive ? t('Enable') : t('Disable')}
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>

            {/* Generated Password Display */}
            <Dialog open={!!generatedPassword} onOpenChange={() => { setGeneratedPassword(''); setPasswordCopied(false); }}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">{t("🔑 Generated Password")}</DialogTitle>
                        <DialogDescription> {t("This password is shown only once. Copy it now and share it securely with the user.")} </DialogDescription>
                    </DialogHeader>
                    <div className="flex items-center gap-2 p-3 bg-muted rounded-lg border font-mono text-lg">
                        <span className="flex-1 select-all">{generatedPassword}</span>
                        <Button variant="ghost" size="icon" onClick={copyPassword}>
                            {passwordCopied ? <Check className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
                        </Button>
                    </div>
                    <div className="rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 flex items-start gap-2">
                        <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
                        <p className="text-xs text-amber-800 dark:text-amber-200"> {t("This password cannot be retrieved later. If lost, use the")} <strong>{t("Reset Password")}</strong> {t("button to generate a new one.")} </p>
                    </div>
                    <DialogFooter>
                        <Button onClick={() => { setGeneratedPassword(''); setPasswordCopied(false); }}>{t("Done")}</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
