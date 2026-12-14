/* eslint-disable @next/next/no-img-element */
'use client';

import { use, useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import {
    ArrowLeft, MessageSquare, User, AlertTriangle,
    Send, Eye, Shield, XCircle, ArrowUpCircle,
    Paperclip, Download, FileIcon, Trash2, Upload,
    Hand, Pencil, X, Check, ChevronDown,
} from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils';
import { PriorityBadge, SeverityBadge, StatusBadge } from '@/components/tickets/ticket-badges';
import { ticketHistoryText } from '@/lib/ticket-history';
import { PRIORITIES } from '@/lib/ticket-levels';
import { TicketReminders } from '@/components/tickets/ticket-reminders';
import { TagChip } from '@/components/tags/tag-chip';
import { TagPicker, type TagPickerOption } from '@/components/tags/tag-picker';
import { describeTagScope, isTagAvailable, type NamedTagScope } from '@/lib/tag-scope';
import { UserSearchCombobox } from '@/components/tickets/user-search-combobox';
import { SavedRepliesMenu } from '@/components/tickets/saved-replies-menu';
import { PersonName, roleLabel } from '@/components/people/person-name';
import { insertAtSelection } from '@/lib/saved-replies';
import { useLanguage } from '@/components/providers/language-provider';
import { parseTicketContent } from '@/lib/ticket-content';

function formatFileSize(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


const CONVERSATION_EVENT_TYPES = ['COMMENT', 'INTERNAL_NOTE'];
const STATUS_OPTIONS = ['NEW', 'OPEN', 'PENDING_USER', 'PENDING_AGENT', 'RESOLVED', 'CLOSED'];

function RenderDescription({ text }: { text: string }) {
    const { t } = useLanguage();
    return <div className="space-y-2 text-sm">{parseTicketContent(text).map((part, index) => {
        if (part.kind === 'inline-image') return <div key={index} className="my-2"><img src={part.url} alt={part.alt} className="max-h-96 max-w-full rounded-lg border shadow-sm" />{part.alt ? <p className="mt-1 text-xs text-muted-foreground">{part.alt}</p> : null}</div>;
        if (part.kind === 'external-image-link') return <p key={index} className="rounded border bg-muted/30 p-2 text-xs">{t("Remote image blocked.")} <a href={part.url} target="_blank" rel="noopener noreferrer" className="underline">{t("Open link")}</a>{part.alt ? `: ${part.alt}` : ''}</p>;
        if (part.kind === 'blocked-image') return <p key={index} className="rounded border bg-muted/30 p-2 text-xs text-muted-foreground">{t("Unsafe image reference blocked")}{part.alt ? `: ${part.alt}` : ''}.</p>;
        return part.value ? <p key={index} className="whitespace-pre-wrap">{part.value}</p> : null;
    })}</div>;
}
export default function TicketDetailPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = use(params);
    const { t, language } = useLanguage();
    const { data: session } = useSession();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const router = useRouter();
    const [comment, setComment] = useState('');
    const [isInternal, setIsInternal] = useState(false);
    const [escalateOpen, setEscalateOpen] = useState(false);
    const [escalateReason, setEscalateReason] = useState('');
    const [escalateToId, setEscalateToId] = useState('');
    const [assignmentCandidateId, setAssignmentCandidateId] = useState('');
    const [editingEventId, setEditingEventId] = useState<string | null>(null);
    const [editContent, setEditContent] = useState('');
    const [timelineOpen, setTimelineOpen] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const commentInputRef = useRef<HTMLTextAreaElement>(null);
    const assignmentRequestLock = useRef(false);

    const isAgent = session?.user?.role === 'AGENT' || session?.user?.role === 'ADMIN' || session?.user?.role === 'SUPER_ADMIN';

    useEffect(() => {
        if (!isAgent) return;
        let active = true;
        const heartbeat = () => {
            if (active) void fetch(`/api/tickets/${id}/presence`, { method: 'POST' });
        };
        heartbeat();
        const interval = window.setInterval(heartbeat, 45_000);
        return () => {
            active = false;
            window.clearInterval(interval);
            void fetch(`/api/tickets/${id}/presence`, { method: 'DELETE', keepalive: true });
        };
    }, [id, isAgent]);
    const { data: ticket, isLoading, isError, error, refetch } = useQuery({
        queryKey: ['ticket', id],
        queryFn: async () => {
            const res = await fetch(`/api/tickets/${id}`);
            if (!res.ok) throw Object.assign(new Error('Failed to fetch ticket'), { status: res.status });
            return res.json();
        },
        refetchInterval: 15000,
    });

    const { data: users } = useQuery({
        queryKey: ['users'],
        queryFn: async () => {
            const res = await fetch('/api/users');
            if (!res.ok) throw new Error('Failed to load users');
            const values = await res.json();
            if (!Array.isArray(values)) throw new Error('Invalid users response');
            return values;
        },
        enabled: isAgent,
    });

    const { data: categories } = useQuery({
        queryKey: ['categories', ticket?.queueId],
        queryFn: async () => {
            const res = await fetch(`/api/categories?queueId=${ticket.queueId}`);
            if (!res.ok) throw new Error('Failed to load department categories');
            return res.json();
        },
        enabled: isAgent && !!ticket?.queueId,
    });

    // Tags that can be added here; tags the ticket already carries stay even if they no longer fit.
    const { data: availableTags = [] } = useQuery<Array<TagPickerOption & { allDepartments: boolean; scopes: NamedTagScope[] }>>({
        queryKey: ['tags', 'ticket', ticket?.queueId, ticket?.categoryId ?? null],
        queryFn: async () => {
            const params = new URLSearchParams({ queueId: ticket.queueId, categoryId: ticket.categoryId ?? '' });
            const res = await fetch(`/api/tags?${params}`);
            if (!res.ok) throw new Error('Failed to load tags');
            return res.json();
        },
        enabled: Boolean(ticket?.tagPermissions?.editable && ticket?.queueId),
    });
    const [tagDraft, setTagDraft] = useState<string[] | null>(null);

    const updateTicket = useMutation({
        mutationFn: async (data: Record<string, unknown>) => {
            const res = await fetch(`/api/tickets/${id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...data, expectedVersion: ticket.version }),
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to update');
            }
            return res.json();
        },
        onSuccess: () => {
            for (const queryKey of [['ticket', id], ['tickets'], ['queue-tickets'], ['dashboard-stats']]) void queryClient.invalidateQueries({ queryKey });
            toast({ title: t('Ticket updated') });
        },
        onError: (e: Error) => {
            toast({ title: t('Error'), description: t(e.message), variant: 'destructive' });
        },
    });

    const assignmentMutation = useMutation({
        mutationFn: async ({ operation, userId }: { operation: 'add' | 'remove' | 'claim' | 'unclaim'; userId?: string }) => {
            const claim = operation === 'claim' || operation === 'unclaim';
            const method = operation === 'remove' || operation === 'unclaim' ? 'DELETE' : 'POST';
            const versionQuery = `expectedVersion=${encodeURIComponent(String(ticket.version))}`;
            const endpoint = claim
                ? `/api/tickets/${id}/assignees/claim${method === 'DELETE' ? `?${versionQuery}` : ''}`
                : `/api/tickets/${id}/assignees${method === 'DELETE' ? `?userId=${encodeURIComponent(userId ?? '')}&${versionQuery}` : ''}`;
            const res = await fetch(endpoint, {
                method,
                headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
                body: method === 'POST' ? JSON.stringify(claim ? { expectedVersion: ticket.version } : { userId, expectedVersion: ticket.version }) : undefined,
            });
            const payload = await res.json();
            if (!res.ok) throw new Error(payload.error || 'Assignment operation failed');
            return { payload, operation };
        },
        onSuccess: ({ payload, operation }) => {
            setAssignmentCandidateId('');
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            queryClient.invalidateQueries({ queryKey: ['tickets'] });
            queryClient.invalidateQueries({ queryKey: ['queue-tickets'] });
            queryClient.invalidateQueries({ queryKey: ['dashboard'] });
            toast({ title: t(payload.alreadyAssigned ? 'Already assigned' : operation === 'remove' || operation === 'unclaim' ? 'Assignee removed' : 'Assignee added') });
        },
        onError: (error: Error) => toast({ title: t('Assignment failed'), description: t(error.message), variant: 'destructive' }),
        onSettled: () => { assignmentRequestLock.current = false; },
    });
    const runAssignment = (operation: 'add' | 'remove' | 'claim' | 'unclaim', userId?: string) => {
        if (assignmentRequestLock.current) return;
        assignmentRequestLock.current = true;
        assignmentMutation.mutate({ operation, userId });
    };
    const addComment = useMutation({
        mutationFn: async () => {
            const res = await fetch(`/api/tickets/${id}/comments`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ content: comment, isInternal }),
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                throw new Error(payload?.error || 'Failed to add comment');
            }
            return res.json();
        },
        onSuccess: () => {
            setComment('');
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t(isInternal ? 'Internal note added' : 'Comment added') });
        },
        onError: (error: Error) => toast({ title: t('Reply could not be sent'), description: t(error.message), variant: 'destructive' }),
    });

    const editComment = useMutation({
        mutationFn: async ({ eventId, content }: { eventId: string; content: string }) => {
            const res = await fetch(`/api/tickets/${id}/comments`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ eventId, content }),
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to edit');
            }
            return res.json();
        },
        onSuccess: () => {
            setEditingEventId(null);
            setEditContent('');
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t('Timeline entry updated') });
        },
        onError: (e: Error) => {
            toast({ title: t('Error'), description: t(e.message), variant: 'destructive' });
        },
    });

    const deleteComment = useMutation({
        mutationFn: async (eventId: string) => {
            const res = await fetch(`/api/tickets/${id}/comments?eventId=${eventId}`, {
                method: 'DELETE',
            });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to remove timeline entry');
            }
            return res.json();
        },
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t('Timeline entry removed from conversation') });
        },
        onError: (e: Error) => {
            toast({ title: t('Error'), description: t(e.message), variant: 'destructive' });
        },
    });

    const deleteTicket = useMutation({
        mutationFn: async () => {
            const res = await fetch(`/api/tickets/${id}?expectedVersion=${encodeURIComponent(String(ticket.version))}`, { method: 'DELETE' });
            if (!res.ok) {
                const err = await res.json();
                throw new Error(err.error || 'Failed to withdraw');
            }
            return res.json();
        },
        onSuccess: () => {
            toast({ title: t('Ticket withdrawn') });
            router.push('/tickets');
        },
        onError: (e: Error) => {
            toast({ title: t('Error'), description: t(e.message), variant: 'destructive' });
        },
    });

    const escalateTicket = useMutation({
        mutationFn: async () => {
            const res = await fetch(`/api/tickets/${id}/escalate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ escalateToId: escalateToId || null, reason: escalateReason, expectedVersion: ticket.version }),
            });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error || 'Failed'); }
            return res.json();
        },
        onSuccess: (data) => {
            setEscalateOpen(false); setEscalateReason(''); setEscalateToId('');
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t('Ticket escalated to level {level}', { level: data.escalationLevel }) });
        },
        onError: (e: Error) => toast({ title: t('Escalation failed'), description: t(e.message), variant: 'destructive' }),
    });

    // File upload to existing ticket
    const uploadToTicket = useCallback(async (file: File) => {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('ticketId', id);
        fd.append('isInternal', String(isInternal));
        try {
            const res = await fetch('/api/upload', { method: 'POST', body: fd });
            if (!res.ok) { const err = await res.json(); throw new Error(err.error); }
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t('File uploaded') });
        } catch (err: any) {
            toast({ title: t('Upload failed'), description: t(err.message), variant: 'destructive' });
        }
    }, [id, isInternal, queryClient, toast, t]);

    const deleteAttachment = async (attachmentId: string) => {
        try {
            const res = await fetch(`/api/upload/${attachmentId}`, { method: 'DELETE' });
            if (!res.ok) throw new Error('Failed');
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t('Attachment removed') });
        } catch {
            toast({ title: t('Failed to delete'), variant: 'destructive' });
        }
    };

    const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
        const files = Array.from(e.target.files ?? []);
        files.forEach(f => uploadToTicket(f));
        e.target.value = '';
    };

    // Handle paste in comment textarea
    const handleCommentPaste = useCallback((e: React.ClipboardEvent) => {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of Array.from(items)) {
            if (item.type.startsWith('image/')) {
                e.preventDefault();
                const file = item.getAsFile();
                if (file) {
                    const named = new File([file], `screenshot-${Date.now()}.png`, { type: file.type });
                    uploadToTicket(named);
                }
                break;
            }
        }
    }, [uploadToTicket]);

    // Saved replies are inserted where the caret was, never replacing the draft or sending it.
    const insertIntoComment = useCallback((text: string) => {
        const input = commentInputRef.current;
        const next = insertAtSelection(comment, text, input?.selectionStart ?? null, input?.selectionEnd ?? null);
        setComment(next.value);
        requestAnimationFrame(() => {
            input?.focus();
            input?.setSelectionRange(next.caret, next.caret);
        });
    }, [comment]);

    const isConversationEvent = (event: any) => CONVERSATION_EVENT_TYPES.includes(event.type);
    // Tells same-named people apart in the conversation: who asked, and in what role others answer.
    const authorTag = (event: any): string | null => event.userId === ticket?.requesterId ? 'Requester' : roleLabel(event.user?.role);

    // The server decides who may edit or delete each entry (own entries, or
    // moderation by an administrator of this ticket's department); see src/lib/ticket-moderation.ts.
    const canEditTimelineEvent = (event: any) => Boolean(event.permissions?.canEdit && event.content && isConversationEvent(event));
    const canDeleteTimelineEvent = (event: any) => Boolean(event.permissions?.canDelete && isConversationEvent(event));

    if (isLoading) {
        return (
            <div className="flex items-center justify-center py-20">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
            </div>
        );
    }

    if (!ticket) {
        return (
            <div className="flex flex-col items-center justify-center py-20 text-center">
                <XCircle className="h-12 w-12 text-destructive mb-4" />
                <h2 className="text-xl font-bold">{t(isError && (error as Error & { status?: number })?.status !== 404 ? 'Ticket could not be loaded' : 'Ticket not found')}</h2>{isError ? <Button variant="outline" onClick={() => void refetch()}>{t('Retry')}</Button> : null}
                <Button asChild variant="outline" className="mt-4"><Link href="/tickets">{t("Back to tickets")}</Link></Button>
            </div>
        );
    }

    const activeAttachments = (ticket.attachments ?? []).filter((attachment: any) => !attachment.deletedAt && attachment.path);
    const removedAttachments = (ticket.attachments ?? []).filter((attachment: any) => Boolean(attachment.deletedAt));
    const isRequester = ticket.requesterId === session?.user?.id;
    const assignments = ticket.assignments ?? [];
    type TicketTagView = { id: string; name: string; color: string; allDepartments?: boolean; scopes?: NamedTagScope[] };
    const ticketTags: TicketTagView[] = (ticket.tags ?? []).map((entry: { tag: TicketTagView }) => entry.tag);
    const ticketPlace = ticket.category?.name ? `${ticket.queue?.name} › ${ticket.category.name}` : ticket.queue?.name ?? '';
    // Requesters receive tags without scopes; for them every tag simply displays.
    const tagFits = (tag: TicketTagView) => !tag.scopes || isTagAvailable({ allDepartments: Boolean(tag.allDepartments), scopes: tag.scopes }, ticket.queueId, ticket.categoryId ?? null);
    const tagHint = (tag: TicketTagView) => !tag.scopes ? undefined : tagFits(tag)
        ? t('Available in: {scope}', { scope: t(describeTagScope({ allDepartments: Boolean(tag.allDepartments), scopes: tag.scopes })) })
        : t('Not used in {place}. Kept from an earlier department or category; it can be removed but not added again here.', { place: ticketPlace });
    const currentTagIds = ticketTags.map((tag) => tag.id);
    const unavailableTagCount = ticketTags.filter((tag) => !tagFits(tag)).length;
    const tagOptions: TagPickerOption[] = availableTags.map((tag) => ({ id: tag.id, name: tag.name, color: tag.color, hint: t(describeTagScope(tag)) }));
    const commitTagDraft = (open: boolean) => {
        if (open || !tagDraft) return;
        const changed = tagDraft.length !== currentTagIds.length || tagDraft.some((tagId) => !currentTagIds.includes(tagId));
        if (changed) updateTicket.mutate({ tagIds: tagDraft });
        setTagDraft(null);
    };
    const assignedToCurrentUser = assignments.some((assignment: any) => assignment.userId === session?.user?.id);
    const canDeleteTicket = ticket.status !== 'WITHDRAWN' && (session?.user?.role === 'SUPER_ADMIN' || (isRequester && assignments.length === 0));
    const conversationEvents = (ticket.timeline ?? []).filter((event: any) => isConversationEvent(event));
    const timelineEvents = (ticket.timeline ?? []).filter((event: any) => !isConversationEvent(event));

    const renderTimelineEntry = (event: any, compact = false) => {
        const isEditing = editingEventId === event.id;
        const showEditBtn = canEditTimelineEvent(event);
        const showDeleteBtn = canDeleteTimelineEvent(event);
        const isEdited = event.metadata?.edited;
        const isDeleted = Boolean(event.deletedAt);

        return (
            <div
                key={event.id}
                data-conversation-author={compact ? undefined : event.userId === session?.user?.id ? 'self' : 'other'}
                className={cn(
                    'flex gap-3 animate-fade-in',
                    !compact && 'w-full sm:max-w-[90%] rounded-lg border p-3',
                    !compact && (event.userId === session?.user?.id ? 'ml-auto bg-primary/5 border-primary/20 flex-row-reverse' : 'mr-auto bg-muted/30'),
                    event.type === 'INTERNAL_NOTE' && 'bg-amber-50 dark:bg-amber-950/20 p-3 rounded-lg border border-amber-200 dark:border-amber-800',
                    compact && event.type !== 'INTERNAL_NOTE' && 'rounded-lg border bg-muted/20 p-3'
                )}
            >
                <Avatar className={cn('shrink-0 mt-0.5', compact ? 'h-7 w-7' : 'h-8 w-8')}>
                    <AvatarFallback className="text-xs bg-gradient-to-br from-indigo-500 to-purple-600 text-white">
                        {event.user?.name?.split(' ').map((n: string) => n[0]).join('') ?? '?'}
                    </AvatarFallback>
                </Avatar>
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                        <PersonName person={event.user} ticketId={ticket.id} hint={ticket.peopleHints?.[event.userId]} className="text-sm font-medium" />
                        {!compact && event.userId === session?.user?.id ? <Badge variant="outline" className="text-xs">{t('You')}</Badge> : null}
                        {!compact && event.userId !== session?.user?.id && authorTag(event) ? <Badge variant="secondary" className="text-[11px] font-normal">{t(authorTag(event)!)}</Badge> : null}
                        {event.type === 'INTERNAL_NOTE' && (
                            <Badge variant="outline" className="text-xs text-amber-600 border-amber-300">
                                <Eye className="h-3 w-3 mr-1" /> {t("Internal")}
                            </Badge>
                        )}
                        {event.type === 'ESCALATED' && (
                            <Badge variant="destructive" className="text-xs gap-1">
                                <ArrowUpCircle className="h-3 w-3" /> {t("Escalated")}
                            </Badge>
                        )}
                        {event.type === 'STATUS_CHANGE' && (
                            <Badge variant="secondary" className="text-xs">{t("Status Change")}</Badge>
                        )}
                        {event.type === 'ASSIGNMENT_CHANGE' && (
                            <Badge variant="secondary" className="text-xs">{t("Assignment")}</Badge>
                        )}
                        {event.type === 'PRIORITY_CHANGE' && (
                            <Badge variant="secondary" className="text-xs">{t("Priority")}</Badge>
                        )}
                        {isEdited && (
                            <span className="text-xs text-muted-foreground italic">{t("(edited)")}</span>
                        )}
                        {isDeleted && (
                            <Badge variant="outline" className="text-xs text-muted-foreground">
                                {event.deletedBy?.name
                                    ? t('Deleted by {name} · {time}', { name: event.deletedBy.name, time: new Date(event.deletedAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB') })
                                    : t('Deleted')}
                            </Badge>
                        )}
                        {isDeleted && session?.user?.role === 'SUPER_ADMIN' && (
                            <span className="text-xs text-muted-foreground italic">{t('Original text visible to Super Admins only')}</span>
                        )}
                        <span className="text-xs text-muted-foreground">
                            {new Date(event.createdAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}
                        </span>

                        {(showEditBtn || showDeleteBtn) && !isEditing && (
                            <div className="ml-auto flex gap-1">
                                {showEditBtn && (
                                    <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-primary"
                                        onClick={() => { setEditingEventId(event.id); setEditContent(event.content || ''); }}>
                                        <Pencil className="h-3 w-3" />
                                    </Button>
                                )}
                                {showDeleteBtn && (
                                    <ConfirmDestructiveAction
                                        title={t("Remove timeline entry?")}
                                        description={t("Everyone will see a \"Deleted\" placeholder instead of this message. Super Admins can still read the original text for audit purposes.")}
                                        pending={deleteComment.isPending}
                                        onConfirm={() => deleteComment.mutate(event.id)}
                                        trigger={
                                            <Button variant="ghost" size="icon" className="h-6 w-6 text-muted-foreground hover:text-destructive" aria-label={t("Remove timeline entry")}>
                                                <Trash2 className="h-3 w-3" />
                                            </Button>
                                        }
                                    />
                                )}
                            </div>
                        )}
                    </div>

                    {isEditing ? (
                        <div className="mt-2 space-y-2">
                            <Textarea value={editContent} onChange={e => setEditContent(e.target.value)} rows={3} autoFocus />
                            <div className="flex gap-2">
                                <Button size="sm" className="gap-1" disabled={editComment.isPending}
                                    onClick={() => editComment.mutate({ eventId: event.id, content: editContent })}>
                                    <Check className="h-3 w-3" /> {t("Save")}
                                </Button>
                                <Button size="sm" variant="ghost" className="gap-1"
                                    onClick={() => { setEditingEventId(null); setEditContent(''); }}>
                                    <X className="h-3 w-3" /> {t("Cancel")}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        event.content && <RenderDescription text={ticketHistoryText(event, language, t)} />
                    )}
                </div>
            </div>
        );
    };

    return (
        <div className="space-y-6">
            {/* Header */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-2 sm:gap-3">
<Button asChild variant="ghost" size="icon" className="shrink-0"><Link href="/tickets" aria-label={t("Back to tickets")}><ArrowLeft className="h-4 w-4" /></Link></Button>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm text-muted-foreground">{ticket.key}</span>
                            <StatusBadge value={ticket.status} />
                            {ticket.priority ? <PriorityBadge value={ticket.priority} /> : null}
                            {ticket.severity ? <SeverityBadge value={ticket.severity} /> : null}
                            {ticket.escalationLevel > 0 && (
                                <Badge variant="destructive" className="gap-1"><ArrowUpCircle className="h-3 w-3" /> {t("Escalated L")}{ticket.escalationLevel}</Badge>
                            )}
                            {ticket.slaInfo?.resolutionBreached && (
                                <Badge variant="destructive" className="gap-1"><AlertTriangle className="h-3 w-3" /> {t("SLA Breached")}</Badge>
                            )}
                        </div>
                        <h1 className="mt-1.5 text-xl font-bold sm:text-2xl">{ticket.title}</h1>
                    </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">
                    {isAgent && ticket.status !== 'WITHDRAWN' && !assignedToCurrentUser ? (
                        <Button onClick={() => runAssignment('claim')} className="gap-2 bg-emerald-600 shadow-lg hover:bg-emerald-700" disabled={assignmentMutation.isPending}>
                            <Hand className="h-4 w-4" /> {t("Claim Ticket")}
                        </Button>
                    ) : null}
                    {isAgent && ticket.status !== 'WITHDRAWN' && assignedToCurrentUser ? (
                        <Button variant="outline" onClick={() => runAssignment('unclaim')} className="gap-2" disabled={assignmentMutation.isPending}>
                            <Check className="h-4 w-4" /> {t("Assigned · Unclaim myself")}
                        </Button>
                    ) : null}

                    {/* Super administrators can delete any ticket; requesters can withdraw unassigned tickets. */}
                    {canDeleteTicket && (
                        <ConfirmDestructiveAction
                            title={t("Withdraw ticket?")}
                            description={<>{t("Ticket")} <strong>{ticket.key}</strong> {t("will be marked withdrawn. Its conversation, attachments, and audit history will be retained.")}</>}
                            pending={deleteTicket.isPending}
                            onConfirm={() => deleteTicket.mutate()}
                            trigger={
                                <Button variant="destructive" size="sm" className="gap-1.5">
                                    <Trash2 className="h-3.5 w-3.5" /> {t("Withdraw")}
                                </Button>
                            }
                        />
                    )}

                    {Array.isArray(ticket.presenceInfo?.viewers) && ticket.presenceInfo.viewers.some((viewer: { id: string }) => viewer.id !== session?.user?.id) && (
                        <Badge variant="outline" className="gap-1 text-muted-foreground">
                            <Eye className="h-3 w-3" /> {t("Viewing now:")} {ticket.presenceInfo.viewers
                                .filter((viewer: { id: string }) => viewer.id !== session?.user?.id)
                                .map((viewer: { name: string }) => viewer.name)
                                .join(', ')} {t("· non-exclusive presence")}
                        </Badge>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Main content */}
                <div className="lg:col-span-2 space-y-6">
                    {/* Opening request: author and original submitted content */}
                    <Card className="overflow-hidden border border-primary/15 shadow-sm">
                        <CardHeader className="flex flex-row items-center gap-3 bg-primary/5 pb-4">
                            <Avatar className="h-10 w-10 shrink-0"><AvatarFallback className="bg-primary text-primary-foreground">{ticket.requester?.name?.split(' ').map((name: string) => name[0]).join('') || '?'}</AvatarFallback></Avatar>
                            <div className="min-w-0"><p className="text-xs text-muted-foreground">{t('Requested by')}</p><p className="break-words font-semibold text-primary"><PersonName person={ticket.requester} ticketId={ticket.id} hint={ticket.peopleHints?.[ticket.requesterId]} /></p><time className="text-xs text-muted-foreground" dateTime={ticket.createdAt}>{new Date(ticket.createdAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}</time></div>
                        </CardHeader>
                        <CardContent className="space-y-2 p-5"><h2 className="text-sm font-semibold">{t('Description')}</h2>{ticket.description ? <RenderDescription text={ticket.description} /> : <p className="text-sm text-muted-foreground">{t('No description provided')}</p>}</CardContent>
                    </Card>

                    {/* Immutable historical form submission */}
                    {ticket.historicalForm && ticket.historicalForm.fields.some((field: { builtIn: string | null }) => !field.builtIn) ? (
                        <Card className="border-0 shadow-sm">
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base">{t('Submitted answers')}</CardTitle>
                                <p className="text-xs text-muted-foreground">{ticket.historicalForm.templateName} {t("· version")} {ticket.historicalForm.version}</p>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                {ticket.historicalForm.fields
                                    .filter((field: { builtIn: string | null }) => !field.builtIn)
                                    .map((field: { id: string; fieldKey: string; label: string }) => {
                                        const value = ticket.historicalForm.values[field.fieldKey];
                                        if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0)) return null;
                                        const display = typeof value === 'boolean' ? (value ? t('Yes') : t('No')) : Array.isArray(value)
                                            ? value.map((item) => typeof item === 'object' && item && 'filename' in item ? String(item.filename) : String(item)).join(', ')
                                            : String(value);
                                        return (
                                            <div key={field.id} className="flex flex-col text-sm">
                                                <span className="text-xs text-muted-foreground">{field.label}</span>
                                                <span className="mt-0.5 whitespace-pre-wrap font-medium">{display}</span>
                                            </div>
                                        );
                                    })}
                            </CardContent>
                        </Card>
                    ) : null}
                    {/* Attachments */}
                    {(ticket.attachments ?? []).length > 0 && (
                        <Card className="border-0 shadow-sm">
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base flex items-center gap-2">
                                    <Paperclip className="h-4 w-4 text-primary" /> {t("Attachments (")}{activeAttachments.length})
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                {activeAttachments.map((att: any) => (
                                    <div key={att.id} className="flex items-center gap-3 p-2 rounded-lg border bg-muted/30">
                                        <FileIcon className="h-8 w-8 text-muted-foreground p-1 shrink-0" />
                                        <div className="flex-1 min-w-0">
                                            <p className="text-sm font-medium truncate">{att.filename}{att.isInternal ? <Badge variant="outline" className="ml-2 text-amber-700">{t('Internal')}</Badge> : null}</p>
                                            <p className="text-xs text-muted-foreground">{formatFileSize(att.size)} · {t(att.scanStatus === 'CLEAN' ? 'Malware scan passed' : 'Malware scanner not configured')}</p>
                                        </div>
                                        <Button asChild size="icon" variant="ghost" className="h-8 w-8"><a href={att.path} download={att.filename} aria-label={t("Download {name}", { name: att.filename })}><Download className="h-3.5 w-3.5" /></a></Button>
                                        {att.canDelete ? (
                                            <ConfirmDestructiveAction
                                                title={t("Remove attachment?")}
                                                description={<>{t("The file")} <strong>{att.filename}</strong> {t("will be deleted from CompDesk. Only its name, size and who removed it are kept; copies may remain in your backups.")}</>}
                                                onConfirm={() => void deleteAttachment(att.id)}
                                                trigger={<Button size="icon" variant="ghost" className="h-8 w-8 text-destructive" aria-label={t("Remove {name}", { name: att.filename })}><Trash2 className="h-3.5 w-3.5" /></Button>}
                                            />
                                        ) : null}
                                    </div>
                                ))}
                                {removedAttachments.map((att: any) => (
                                    <div key={att.id} className="flex items-center gap-3 rounded-lg border border-dashed p-2 text-muted-foreground">
                                        <FileIcon className="h-8 w-8 p-1 shrink-0" />
                                        <div className="min-w-0">
                                            <p className="text-sm font-medium truncate">{att.filename}</p>
                                            <p className="text-xs">{t("File removed")}</p>
                                        </div>
                                    </div>
                                ))}                            </CardContent>
                        </Card>
                    )}

                    {/* Conversation */}
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <MessageSquare className="h-4 w-4 text-primary" /> {t("Conversation")}
                            </CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-4">
                            {conversationEvents.length > 0 ? (
                                conversationEvents.map((event: any) => renderTimelineEntry(event))
                            ) : (
                                <div className="rounded-lg border border-dashed py-8 text-center">
                                    <p className="text-sm text-muted-foreground">{t("No conversation yet.")}</p>
                                </div>
                            )}

                            {/* Comment input */}
                            <Separator className="my-4" />
                            <div className="space-y-3">
                                {isAgent && ticket.status !== 'WITHDRAWN' && (
                                    <div className="flex items-center gap-2">
                                        <Button
                                            variant={isInternal ? 'default' : 'outline'}
                                            size="sm"
                                            onClick={() => setIsInternal(!isInternal)}
                                            disabled={addComment.isPending}
                                            className={isInternal ? 'bg-amber-500 hover:bg-amber-600' : ''}
                                        >
                                            <Eye className="h-3.5 w-3.5 mr-1" />
                                            {t(isInternal ? 'Internal Note' : 'Public Reply')}
                                        </Button>
                                        <SavedRepliesMenu draft={comment} onInsert={insertIntoComment} disabled={addComment.isPending} />
                                    </div>
                                )}
                                <Textarea
                                    ref={commentInputRef}
                                    placeholder={t(isInternal ? 'Write an internal note... (Paste screenshots with Ctrl+V)' : 'Write a reply... (Paste screenshots with Ctrl+V)')}
                                    value={comment}
                                    disabled={addComment.isPending}
                                    onChange={(e) => setComment(e.target.value)}
                                    onPaste={handleCommentPaste}
                                    rows={3}
                                    className={isInternal ? 'border-amber-300 focus-visible:ring-amber-400' : ''}
                                />
                                <div className="flex justify-between">
                                    <div className="flex gap-2">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            className="gap-1.5"
                                            onClick={() => fileInputRef.current?.click()}
                                        >
                                            <Upload className="h-3.5 w-3.5" /> {t("Attach file")}
                                        </Button>
                                        <input
                                            ref={fileInputRef}
                                            type="file"
                                            multiple
                                            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.rar,.7z,.txt,.csv"
                                            onChange={handleFileSelect}
                                            className="hidden"
                                        />
                                    </div>
                                    <Button
                                        onClick={() => addComment.mutate()}
                                        disabled={!comment.trim() || addComment.isPending}
                                        className="gap-2"
                                        size="sm"
                                    >
                                        <Send className="h-3.5 w-3.5" />
                                        {t(isInternal ? 'Add Note' : 'Send Reply')}
                                    </Button>
                                </div>
                            </div>
                        </CardContent>
                    </Card>
                </div>

                {/* Sidebar */}
                <div className="space-y-4">
                    {/* Details */}
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base">{t("Details")}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3">
                            <div className="flex justify-between gap-4 text-sm">
                                <span className="shrink-0 text-muted-foreground">{t("Department")}</span>
                                <span className="text-right font-medium">{ticket.queue?.name}</span>
                            </div>
                            <div className="flex justify-between gap-4 text-sm">
                                <span className="shrink-0 text-muted-foreground">{t("Category")}</span>
                                <span className="text-right font-medium">{ticket.category?.name ?? '—'}</span>
                            </div>
                            {ticket.tagPermissions?.visible ? (
                                <div className="flex justify-between gap-4 text-sm">
                                    <span className="shrink-0 text-muted-foreground">{t("Tags")}</span>
                                    {ticketTags.length ? (
                                        <div className="flex min-w-0 flex-wrap justify-end gap-1">
                                            {ticketTags.map((tag) => <TagChip key={tag.id} tag={tag} size="sm" unavailable={!tagFits(tag)} hint={tagHint(tag)} />)}
                                        </div>
                                    ) : <span className="font-medium">—</span>}
                                </div>
                            ) : null}
                            <div className="flex justify-between gap-4 text-sm">
                                <span className="text-muted-foreground">{t("Requester")}</span>
                                <span className="min-w-0 text-right font-semibold text-primary"><PersonName person={ticket.requester} ticketId={ticket.id} hint={ticket.peopleHints?.[ticket.requesterId]} /></span>
                            </div>
                            <div className="flex justify-between gap-4 text-sm">
                                <span className="text-muted-foreground">{t("Assignees")}</span>
                                <span className="min-w-0 text-right font-medium">{assignments.length ? assignments.map((assignment: any, index: number) => (
                                    <span key={assignment.userId}>{index > 0 ? ', ' : null}<PersonName person={assignment.user} ticketId={ticket.id} hint={ticket.peopleHints?.[assignment.userId]} /></span>
                                )) : t('Unassigned')}</span>
                            </div>
                            {ticket.historicalForm ? (
                                <div className="flex justify-between gap-4 text-sm">
                                    <span className="text-muted-foreground">{t("Ticket form")}</span>
                                    <span className="text-right font-medium">{ticket.historicalForm.templateName} v{ticket.historicalForm.version}</span>
                                </div>
                            ) : null}
                            <Separator />
                            <div className="flex justify-between gap-4 text-sm">
                                <span className="text-muted-foreground">{t("Created")}</span>
                                <span className="text-xs">{new Date(ticket.createdAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}</span>
                            </div>
                            <div className="flex justify-between gap-4 text-sm">
                                <span className="text-muted-foreground">{t("Updated")}</span>
                                <span className="text-xs">{new Date(ticket.updatedAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}</span>
                            </div>
                            {ticket.dueAt && (
                                <div className="flex justify-between gap-4 text-sm">
                                    <span className="text-muted-foreground">{t("Due")}</span>
                                    <span className={`text-xs ${ticket.slaInfo?.resolutionBreached ? 'text-destructive font-bold' : ''}`}>
                                        {new Date(ticket.dueAt).toLocaleString(language === 'fr' ? 'fr-FR' : 'en-GB')}
                                    </span>
                                </div>
                            )}
                        </CardContent>
                    </Card>

                    {/* Actions */}
                    {isAgent && ticket.status !== 'WITHDRAWN' && (
                        <Card className="border-0 shadow-sm">
                            <CardHeader className="pb-3">
                                <CardTitle className="text-base flex items-center gap-2">
                                    <Shield className="h-4 w-4 text-primary" /> {t("Actions")}
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                <div className="space-y-2">
                                    <label className="text-xs font-medium text-muted-foreground">{t("Status")}</label>
                                    <Select
                                        value={ticket.status}
                                        onValueChange={(v) => updateTicket.mutate({ status: v })}
                                    >
                                        <SelectTrigger className="h-9">
                                            <StatusBadge value={ticket.status} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {STATUS_OPTIONS.map((s) => (
                                                <SelectItem key={s} value={s}>
                                                    <StatusBadge value={s} />
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div className="space-y-3">
                                    <label className="text-xs font-medium text-muted-foreground">{t("Assignees")}</label>
                                    {assignments.length === 0 ? <p className="text-sm font-medium text-amber-700 dark:text-amber-300">{t("Unassigned")}</p> : (
                                        <div className="space-y-2">
                                            {assignments.map((assignment: any) => (
                                                <div key={assignment.id} className="flex items-center justify-between gap-2 rounded-md border p-2">
                                                    <div className="min-w-0">
                                                        <p className="truncate text-sm font-medium"><PersonName person={assignment.user} ticketId={ticket.id} hint={ticket.peopleHints?.[assignment.userId]} /></p>
                                                        <p className="truncate text-xs text-muted-foreground">{[assignment.user.email, roleLabel(assignment.user.role) ? t(roleLabel(assignment.user.role)!) : null].filter(Boolean).join(' · ')}</p>
                                                    </div>
                                                    <Button type="button" size="icon" variant="ghost" aria-label={t("Remove {name}", { name: assignment.user.name })} disabled={assignmentMutation.isPending} onClick={() => runAssignment('remove', assignment.userId)}>
                                                        <X className="h-4 w-4" />
                                                    </Button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <UserSearchCombobox
                                        kind="assignee"
                                        queueId={ticket.queueId}
                                        categoryId={ticket.categoryId ?? null}
                                        value={assignmentCandidateId}
                                        placeholder={t("Search to add an assignee")}
                                        disabled={assignmentMutation.isPending}
                                        onValueChange={(value) => {
                                            if (!value || assignments.some((assignment: any) => assignment.userId === value) || assignmentMutation.isPending) return;
                                            setAssignmentCandidateId(value);
                                            runAssignment('add', value);
                                        }}
                                    />
                                </div>

                                {ticket.priority ? <div className="space-y-2">
                                    <label className="text-xs font-medium text-muted-foreground">{t("Priority")}</label>
                                    <Select
                                        value={ticket.priority}
                                        onValueChange={(v) => updateTicket.mutate({ priority: v })}
                                    >
                                        <SelectTrigger className="h-9">
                                            <PriorityBadge value={ticket.priority} />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {PRIORITIES.map((p) => (
                                                <SelectItem key={p} value={p}>
                                                    <PriorityBadge value={p} />
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div> : null}

                                {/* Category selector for agents */}
                                <div className="space-y-2">
                                    <label className="text-xs font-medium text-muted-foreground">{t("Category")}</label>
                                    <Select
                                        value={ticket.categoryId ?? 'none'}
                                        onValueChange={(v) => updateTicket.mutate({ categoryId: v === 'none' ? null : v })}
                                    >
                                        <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                                        <SelectContent>
                                            {ticket.canLeaveUncategorized || !ticket.categoryId ? <SelectItem value="none">{t("No category")}</SelectItem> : null}
                                            {/* The current category may be archived, or no longer offered for other tickets. */}
                                            {ticket.category && !(categories ?? []).some((cat: any) => cat.id === ticket.categoryId) ? <SelectItem value={ticket.categoryId}>{ticket.category.name}</SelectItem> : null}
                                            {(categories ?? []).map((cat: any) => (
                                                <SelectItem key={cat.id} value={cat.id}>{cat.name}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                {/* Tags: applied after triage; only tags that fit the current department and category can be added */}
                                {ticket.tagPermissions?.editable ? (
                                    <div className="space-y-2">
                                        <label htmlFor="ticket-tags" className="block text-xs font-medium text-muted-foreground">{t("Tags")}</label>
                                        {ticketTags.length ? (
                                            <div className="flex flex-wrap gap-1.5">
                                                {ticketTags.map((tag) => (
                                                    <TagChip key={tag.id} tag={tag} unavailable={!tagFits(tag)} hint={tagHint(tag)}
                                                        removeLabel={t('Remove tag {name}', { name: tag.name })}
                                                        onRemove={updateTicket.isPending ? undefined : () => updateTicket.mutate({ tagIds: currentTagIds.filter((tagId) => tagId !== tag.id) })} />
                                                ))}
                                            </div>
                                        ) : null}
                                        <TagPicker id="ticket-tags" className="w-full" options={tagOptions} selected={tagDraft ?? currentTagIds} onChange={setTagDraft} onOpenChange={commitTagDraft}
                                            label={t(ticketTags.length ? 'Edit tags' : 'Add tags')} emptyText={t('No tags are available for this department or category')} disabled={updateTicket.isPending} />
                                        {unavailableTagCount > 0 ? <p className="text-[11px] text-muted-foreground">{t('Dashed tags do not apply to this department or category any more. They stay until you remove them.')}</p> : null}
                                    </div>
                                ) : null}

                                {/* Escalate button */}
                                {ticket.status !== 'CLOSED' && ticket.status !== 'RESOLVED' && ticket.status !== 'WITHDRAWN' && (
                                    <Dialog open={escalateOpen} onOpenChange={setEscalateOpen}>
                                        <DialogTrigger asChild>
                                            <Button variant="destructive" size="sm" className="w-full gap-2">
                                                <ArrowUpCircle className="h-3.5 w-3.5" />
                                                {t("Escalate Ticket")}{ticket.escalationLevel > 0 ? t(' (Currently L{level})', { level: ticket.escalationLevel }) : ''}
                                            </Button>
                                        </DialogTrigger>
                                        <DialogContent>
                                            <DialogHeader><DialogTitle>{t("Escalate Ticket")}</DialogTitle></DialogHeader>
                                            <div className="space-y-4">
                                                <div className="space-y-2">
                                                    <Label>{t("Escalate To (optional)")}</Label>
                                                    <Select value={escalateToId} onValueChange={setEscalateToId}>
                                                        <SelectTrigger><SelectValue placeholder={t("Select agent/admin")} /></SelectTrigger>
                                                        <SelectContent>
                                                            {(users ?? []).filter((u: any) => u.role !== 'USER').map((u: any) => (
                                                                <SelectItem key={u.id} value={u.id}>{u.name} ({u.role})</SelectItem>
                                                            ))}
                                                        </SelectContent>
                                                    </Select>
                                                </div>
                                                <div className="space-y-2">
                                                    <Label>{t("Reason")}</Label>
                                                    <Textarea placeholder={t("Why is this ticket being escalated?")} value={escalateReason}
                                                        onChange={(e) => setEscalateReason(e.target.value)} rows={3} />
                                                </div>
                                                <div className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
                                                    <p>{t("Escalating will:")}</p>
                                                    <ul className="list-disc ml-4 mt-1 space-y-0.5">
                                                        <li>{t("Increase escalation level to L")}{(ticket.escalationLevel ?? 0) + 1}</li>
                                                        <li>{t("Re-assign to selected agent (if chosen)")}</li>
                                                        {(ticket.escalationLevel ?? 0) >= 1 && <li>{t("Auto-upgrade priority to URGENT")}</li>}
                                                        <li>{t("Add escalation event to timeline")}</li>
                                                        <li>{t("Notify the escalation target via email")}</li>
                                                    </ul>
                                                </div>
                                            </div>
                                            <DialogFooter>
                                                <Button variant="outline" onClick={() => setEscalateOpen(false)}>{t("Cancel")}</Button>
                                                <Button variant="destructive" onClick={() => escalateTicket.mutate()}
                                                    disabled={escalateTicket.isPending} className="gap-2">
                                                    <ArrowUpCircle className="h-4 w-4" />
                                                    {t(escalateTicket.isPending ? 'Escalating...' : 'Escalate')}
                                                </Button>
                                            </DialogFooter>
                                        </DialogContent>
                                    </Dialog>
                                )}
                            </CardContent>
                        </Card>
                    )}

                    <TicketReminders ticketId={id} status={ticket.status} />

                    {/* Collapsible audit timeline */}
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <button
                                type="button"
                                className="flex w-full items-center justify-between gap-3 text-left"
                                onClick={() => setTimelineOpen((open) => !open)}
                                aria-expanded={timelineOpen}
                            >
                                <CardTitle className="text-base flex items-center gap-2">
                                    <MessageSquare className="h-4 w-4 text-primary" />
                                    {t("Timeline")}
                                    <Badge variant="secondary" className="text-xs">{timelineEvents.length}</Badge>
                                </CardTitle>
                                <ChevronDown className={cn('h-4 w-4 text-muted-foreground transition-transform', timelineOpen && 'rotate-180')} />
                            </button>
                        </CardHeader>
                        {timelineOpen && (
                            <CardContent className="space-y-3">
                                {timelineEvents.length > 0 ? (
                                    timelineEvents.map((event: any) => renderTimelineEntry(event, true))
                                ) : (
                                    <p className="rounded-lg border border-dashed py-6 text-center text-xs text-muted-foreground">
                                        {t("No status, priority, assignment, or escalation events yet.")}
                                    </p>
                                )}
                            </CardContent>
                        )}
                    </Card>

                    {/* Watchers */}
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <CardTitle className="text-base flex items-center gap-2">
                                <User className="h-4 w-4 text-primary" /> {t("Watchers (")}{ticket.watchers?.length ?? 0})
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="flex flex-wrap gap-2">
                                {ticket.watchers?.map((w: any) => (
                                    <Badge key={w.user.id} variant="secondary" className="text-xs">
                                        <PersonName person={w.user} ticketId={ticket.id} hint={ticket.peopleHints?.[w.user.id]} />
                                    </Badge>
                                ))}
                                {(!ticket.watchers || ticket.watchers.length === 0) && (
                                    <p className="text-xs text-muted-foreground">{t("No watchers")}</p>
                                )}
                            </div>
                        </CardContent>
                    </Card>
                </div>
            </div>
        </div>
    );
}
