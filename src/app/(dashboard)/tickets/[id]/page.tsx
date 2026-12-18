'use client';

import { use, useCallback, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';
import { ConfirmDestructiveAction } from '@/components/ui/confirm-destructive-action';
import {
    Bell, BellOff, ArrowLeft, MessageSquare, User, AlertTriangle,
    Send, Eye, LockKeyhole, Shield, XCircle, ArrowUpCircle,
    Paperclip, Trash2, Upload,
    Hand, Pencil, X, Check, ChevronDown,
    RotateCcw, Info, FileText, AlignLeft,
} from 'lucide-react';
import { PAGE_TITLE } from '@/components/layout/page-header';
import { TabTitle } from '@/components/layout/page-title';
import { ChoiceSelect } from '@/components/ui/choice-select';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateMinute } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { PriorityBadge, SeverityBadge, StatusBadge } from '@/components/tickets/ticket-badges';
import { ticketHistoryText } from '@/lib/ticket-history';
import { canReopen, STATUS_CHOICES, statusChoice } from '@/lib/ticket-statuses';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { PRIORITIES } from '@/lib/ticket-levels';
import { TicketReminders } from '@/components/tickets/ticket-reminders';
import { TagChip } from '@/components/tags/tag-chip';
import { TagPicker, type TagPickerOption } from '@/components/tags/tag-picker';
import { describeTagScope, isTagAvailable, type NamedTagScope } from '@/lib/tag-scope';
import { BackToListLink, useLastTicketList } from '@/components/tickets/back-to-list';
import { TicketViewers } from '@/components/tickets/ticket-viewers';
import { useTicketPresence } from '@/components/tickets/use-ticket-presence';
import { UserSearchCombobox } from '@/components/tickets/user-search-combobox';
import { SavedRepliesMenu } from '@/components/tickets/saved-replies-menu';
import { PersonName, roleLabel } from '@/components/people/person-name';
import { useLanguage } from '@/components/providers/language-provider';
import { ticketAnswers } from '@/lib/ticket-form/answers';
import { localizedTemplateText } from '@/lib/ticket-form/built-in-text';
import { RichTextEditor, type RichTextEditorHandle } from '@/components/rich-text/lazy-rich-text-editor';
import type { InlineImage } from '@/components/rich-text/rich-content';
import { MessageText, PlainText } from '@/components/rich-text/message-text';
import { AttachmentViewer, TicketAttachments, type TicketAttachment } from '@/components/tickets/ticket-attachments';
import { TicketTeams } from '@/components/tickets/team-sharing';
import { useReplyAttachments } from '@/components/tickets/use-reply-attachments';
import { previewKind } from '@/lib/attachment-preview-kind';
import { formattedVersion, plainTextToRichDocument, type RichDocument } from '@/lib/rich-text';



const CONVERSATION_EVENT_TYPES = ['COMMENT', 'INTERNAL_NOTE'];

export default function TicketDetailPage({ params }: { params: Promise<{ id: string }> }) {
    const { id } = use(params);
    const { t, language } = useLanguage();
    const { mode: statusMode } = useStatusMode();
    const { data: session } = useSession();
    const { toast } = useToast();
    const queryClient = useQueryClient();
    const router = useRouter();
    const [comment, setComment] = useState('');
    const [commentRich, setCommentRich] = useState<RichDocument | null>(null);
    const [editRich, setEditRich] = useState<RichDocument | null>(null);
    const [viewingAttachmentId, setViewingAttachmentId] = useState<string | null>(null);
    const commentEditor = useRef<RichTextEditorHandle | null>(null);
    const [isInternal, setIsInternal] = useState(false);
    const [escalateOpen, setEscalateOpen] = useState(false);
    const [escalateReason, setEscalateReason] = useState('');
    const [escalateToId, setEscalateToId] = useState('');
    const [assignmentCandidateId, setAssignmentCandidateId] = useState('');
    const [editingEventId, setEditingEventId] = useState<string | null>(null);
    const [editContent, setEditContent] = useState('');
    const [timelineOpen, setTimelineOpen] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const draft = useReplyAttachments();
    const assignmentRequestLock = useRef(false);

    const listHref = useLastTicketList();
    const { data: ticket, isLoading, isError, error, refetch } = useQuery({
        queryKey: ['ticket', id],
        queryFn: async () => {
            const res = await fetch(`/api/tickets/${id}`);
            if (!res.ok) throw Object.assign(new Error('Failed to fetch ticket'), { status: res.status });
            return res.json();
        },
        refetchInterval: 15000,
    });

    const isAgent = ticket?.canHandle === true;
    const viewers = useTicketPresence(id, isAgent);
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
            for (const queryKey of [['ticket', id], ['tickets'], ['dashboard-stats']]) void queryClient.invalidateQueries({ queryKey });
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
            queryClient.invalidateQueries({ queryKey: ['dashboard-stats'] });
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
            const body = await draft.messageBody(comment || t('Attachments'), commentRich, isInternal);
            const res = await fetch(`/api/tickets/${id}/comments`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body,
            });
            if (!res.ok) {
                const payload = await res.json().catch(() => null);
                throw new Error(payload?.error || 'Failed to add comment');
            }
            return res.json();
        },
        onSuccess: () => {
            setComment('');
            setCommentRich(null);
            commentEditor.current?.clear();
            draft.clear();
            queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t(isInternal ? 'Internal note added' : 'Comment added') });
        },
        onError: (error: Error) => toast({ title: t('Reply could not be sent'), description: t(error.message), variant: 'destructive' }),
    });

    const canSend = (commentRich !== null || draft.files.length > 0) && !addComment.isPending;

    const editComment = useMutation({
        mutationFn: async ({ eventId, content, rich }: { eventId: string; content: string; rich: RichDocument | null }) => {
            const res = await fetch(`/api/tickets/${id}/comments`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ eventId, content, ...(rich ? { rich } : {}) }),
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
            router.push(listHref);
        },
        onError: (e: Error) => {
            toast({ title: t('Error'), description: t(e.message), variant: 'destructive' });
        },
    });

    const followTicket = useMutation({
        mutationFn: async (following: boolean) => {
            const res = await fetch(`/api/tickets/${id}/follow`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ following }) });
            if (!res.ok) throw new Error((await res.json()).error || 'Request failed');
        },
        onSuccess: (_data, following) => {
            void queryClient.invalidateQueries({ queryKey: ['ticket', id] });
            toast({ title: t(following ? (isAgent ? 'You will be notified about this ticket' : 'You will be told about new replies') : 'You no longer follow this ticket') });
        },
        onError: (e: Error) => toast({ title: t('Error'), description: t(e.message), variant: 'destructive' }),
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

    // Saved replies are inserted where the caret was, never replacing the draft or sending it.
    const insertIntoComment = useCallback((text: string) => {
        commentEditor.current?.insertText(text);
    }, []);

    const visibleAttachments: TicketAttachment[] = ticket?.attachments ?? [];
    const inlineImages = new Map<string, InlineImage>(visibleAttachments
        .filter((attachment) => attachment.path && !attachment.deletedAt && previewKind(attachment.mimetype) === 'image')
        .map((attachment) => [attachment.id, { id: attachment.id, filename: attachment.filename }]));
    const isConversationEvent = (event: any) => CONVERSATION_EVENT_TYPES.includes(event.type);
    // Tells same-named people apart in the conversation: who asked, and in what role others answer.
    const authorTag = (event: any): string | null => event.userId === ticket?.requesterId ? 'Requester' : event.user?.role === 'USER' ? 'Team member' : roleLabel(event.user?.role);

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
                <h1 className="text-lg font-semibold">{t(isError && (error as Error & { status?: number })?.status !== 404 ? 'Ticket could not be loaded' : 'Ticket not found')}</h1>{isError ? <Button variant="outline" onClick={() => void refetch()}>{t('Retry')}</Button> : null}
                <Button asChild variant="outline" className="mt-4"><BackToListLink>{t("Back to tickets")}</BackToListLink></Button>
            </div>
        );
    }

    const activeAttachments = visibleAttachments.filter((attachment) => !attachment.deletedAt && attachment.path);
    const isRequester = ticket.requesterId === session?.user?.id;
    // Null for the requester, who is always told. Staff and team members who see the ticket can follow it.
    const canFollow = ticket.following !== null && ticket.following !== undefined;
    // A requester who sees a colleague's ticket through a team.
    const viaTeam = canFollow && !isAgent;
    const canReply = ticket.conversationPermissions?.canReply !== false;
    const form = ticket.historicalForm;
    const formAnswers = ticketAnswers(form, language, t);
    const formName = form ? localizedTemplateText({ name: form.templateName, isSystemDefault: form.isSystemDefault }, t).name : '';
    const formVersion = form ? t('Version {version}', { version: form.version }) : undefined;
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
        const own = Boolean(event.userId && event.userId === session?.user?.id);
        const note = event.type === 'INTERNAL_NOTE';
        const reply = !compact && !note;
        const tag = !compact && !own ? authorTag(event) : null;

        return (
            <div
                key={event.id}
                data-conversation-author={compact ? undefined : own ? 'self' : 'other'}
                className={cn(
                    'flex animate-fade-in',
                    compact && 'gap-3 rounded-lg border bg-muted/20 p-3',
                    note && 'sm:mx-10',
                    reply && 'max-w-full gap-2 sm:max-w-[86%]',
                    reply && (own ? 'ml-auto flex-row-reverse' : 'mr-auto'),
                    reply && (isEditing ? 'w-full' : 'w-fit')
                )}
            >
                {!note && (
                    <Avatar className={cn('shrink-0 mt-0.5 h-7 w-7', !compact && 'sm:h-8 sm:w-8')}>
                        <AvatarFallback className="text-xs bg-gradient-to-br from-indigo-500 to-purple-600 text-white">
                            {event.user?.name?.split(' ').map((n: string) => n[0]).join('') ?? '?'}
                        </AvatarFallback>
                    </Avatar>
                )}
                <div className={cn(
                    'min-w-0 flex-1',
                    !compact && 'rounded-lg border p-2.5 sm:p-3',
                    note && 'border-amber-200 border-l-[3px] border-l-amber-500 bg-amber-50 dark:border-amber-400/30 dark:border-l-amber-400 dark:bg-amber-400/10',
                    reply && 'shadow-sm',
                    reply && (own
                        ? 'rounded-tr-sm border-primary/30 bg-primary/[0.14]'
                        : 'rounded-tl-sm border-teal-600/30 bg-teal-500/[0.16] dark:border-teal-400/30 dark:bg-teal-400/[0.16]')
                )}>
                    <div className={cn('flex flex-wrap items-center gap-x-2 gap-y-1', !compact && 'mb-1')}>
                        {note && (
                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
                                <LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" /> {t('Internal Note')}
                            </span>
                        )}
                        <PersonName person={event.user} ticketId={ticket.id} hint={ticket.peopleHints?.[event.userId]} className="text-sm font-medium" />
                        {!compact && own && <Badge variant="outline" className="bg-card text-xs">{t('You')}</Badge>}
                        {tag && (
                            <Badge variant="secondary" className={cn('text-xs font-normal', !note && 'bg-teal-500/15 text-teal-950 dark:bg-teal-400/15 dark:text-teal-100')}>
                                {t(tag)}
                            </Badge>
                        )}
                        {event.type === 'ESCALATED' && (
                            <Badge variant="warning" className="gap-1">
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
                            <span className="text-xs text-foreground/75 italic">{t("(edited)")}</span>
                        )}
                        {isDeleted && (
                            <Badge variant="outline" className="text-xs text-foreground/75">
                                {event.deletedBy?.name
                                    ? t('Deleted by {name} · {time}', { name: event.deletedBy.name, time: formatDateMinute(event.deletedAt, language) })
                                    : t('Deleted')}
                            </Badge>
                        )}
                        {isDeleted && session?.user?.role === 'SUPER_ADMIN' && (
                            <span className="text-xs text-foreground/75 italic">{t('Original text visible to Super Admins only')}</span>
                        )}
                        <div className={cn('flex flex-wrap items-center justify-end gap-x-1', !compact && 'ml-auto')}>
                            <time dateTime={event.createdAt} className={cn('text-xs', compact ? 'text-muted-foreground' : 'text-foreground/75')}>
                                {formatDateMinute(event.createdAt, language)}
                            </time>
                            {!isEditing && showEditBtn && (
                                <Button variant="ghost" size="icon" className="h-6 w-6 text-foreground/75 hover:text-primary" aria-label={t('Edit message')}
                                    onClick={() => { setEditingEventId(event.id); setEditContent(event.content || ''); setEditRich(formattedVersion(event.metadata?.rich, event.content)); }}>
                                    <Pencil className="h-3 w-3" />
                                </Button>
                            )}
                            {!isEditing && showDeleteBtn && (
                                <ConfirmDestructiveAction
                                    title={t("Remove timeline entry?")}
                                    description={t("Everyone will see a \"Deleted\" placeholder instead of this message. Super Admins can still read the original text for audit purposes.")}
                                    pending={deleteComment.isPending}
                                    onConfirm={() => deleteComment.mutate(event.id)}
                                    trigger={
                                        <Button variant="ghost" size="icon" className="h-6 w-6 text-foreground/75 hover:text-destructive" aria-label={t("Remove timeline entry")}>
                                            <Trash2 className="h-3 w-3" />
                                        </Button>
                                    }
                                />
                            )}
                        </div>
                    </div>

                    {isEditing ? (
                        <div className="mt-2 space-y-2">
                            <RichTextEditor
                                initialContent={formattedVersion(event.metadata?.rich, event.content) ?? plainTextToRichDocument(event.content || '')}
                                ariaLabel={t('Edit message')} placeholder={t('Write a reply...')} disabled={editComment.isPending}
                                tone={event.type === 'INTERNAL_NOTE' ? 'internal' : 'default'} minHeight="4rem"
                                onChange={(document, plain) => { setEditRich(document); setEditContent(plain); }}
                                onSubmit={() => { if (editContent.trim()) editComment.mutate({ eventId: event.id, content: editContent, rich: editRich }); }}
                            />
                            <div className="flex gap-2">
                                <Button size="sm" className="gap-1" disabled={editComment.isPending || !editContent.trim()}
                                    onClick={() => editComment.mutate({ eventId: event.id, content: editContent, rich: editRich })}>
                                    <Check className="h-3 w-3" /> {t("Save")}
                                </Button>
                                <Button size="sm" variant="ghost" className="gap-1"
                                    onClick={() => { setEditingEventId(null); setEditContent(''); setEditRich(null); }}>
                                    <X className="h-3 w-3" /> {t("Cancel")}
                                </Button>
                            </div>
                        </div>
                    ) : (
                        event.content && (isConversationEvent(event)
                            ? <MessageText text={event.content} rich={event.metadata?.rich} images={inlineImages} onOpenImage={setViewingAttachmentId} />
                            : <PlainText text={ticketHistoryText(event, language, t, statusMode)} />)
                    )}
                </div>
            </div>
        );
    };

    return (
        // Titles, messages and answers can hold links and references without a space; they wrap instead of widening a phone.
        <div className="space-y-6 break-words">
            <TabTitle title={`${ticket.key} · ${ticket.title}`} />
            {/* Header */}
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-2 sm:gap-3">
                    <Button asChild variant="ghost" size="icon" className="shrink-0"><BackToListLink aria-label={t("Back to tickets")}><ArrowLeft className="h-4 w-4" /></BackToListLink></Button>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm text-muted-foreground">{ticket.key}</span>
                            <StatusBadge value={ticket.status} />
                            {ticket.priority ? <PriorityBadge value={ticket.priority} /> : null}
                            {ticket.severity ? <SeverityBadge value={ticket.severity} /> : null}
                            {ticket.escalationLevel > 0 && (
                                <Badge variant="warning" className="gap-1"><ArrowUpCircle className="h-3 w-3" /> {t("Escalated L")}{ticket.escalationLevel}</Badge>
                            )}
                            {ticket.slaInfo?.resolutionBreached && (
                                <Badge variant="warning" className="gap-1"><AlertTriangle className="h-3 w-3" /> {t("SLA Breached")}</Badge>
                            )}
                        </div>
                        <h1 className={cn(PAGE_TITLE, 'mt-1')}>{ticket.title}</h1>
                    </div>
                </div>

                {/* On a phone the actions are icon-only buttons; each keeps its name for screen readers and as a tooltip. */}
                <div className="flex shrink-0 flex-wrap items-center gap-2 pl-11 sm:pl-0">
                    {isAgent ? <TicketViewers viewers={viewers ?? ticket.presenceInfo?.viewers} currentUserId={session?.user?.id} /> : null}
                    {isAgent && ticket.status !== 'WITHDRAWN' && !assignedToCurrentUser ? (
                        <Button onClick={() => runAssignment('claim')} className="gap-2 max-sm:w-10 max-sm:px-0" disabled={assignmentMutation.isPending} title={t("Claim Ticket")}>
                            <Hand className="h-4 w-4" aria-hidden="true" /> <span className="max-sm:sr-only">{t("Claim Ticket")}</span>
                        </Button>
                    ) : null}
                    {isAgent && ticket.status !== 'WITHDRAWN' && assignedToCurrentUser ? (
                        <Button variant="outline" onClick={() => runAssignment('unclaim')} className="gap-2 max-sm:w-10 max-sm:px-0" disabled={assignmentMutation.isPending} title={t("Assigned · Unclaim myself")}>
                            <Check className="h-4 w-4" aria-hidden="true" /> <span className="max-sm:sr-only">{t("Assigned · Unclaim myself")}</span>
                        </Button>
                    ) : null}

                    {canFollow ? (
                        <Button
                            variant="outline"
                            onClick={() => followTicket.mutate(!ticket.following)}
                            className="gap-2 max-sm:w-10 max-sm:px-0"
                            disabled={followTicket.isPending}
                            title={t(ticket.following ? 'You are notified about this ticket. Unfollow to stop.' : isAgent ? 'Be notified about replies, changes and internal notes on this ticket' : 'Be told about new replies on this ticket')}
                        >
                            {ticket.following ? <BellOff className="h-4 w-4" aria-hidden="true" /> : <Bell className="h-4 w-4" aria-hidden="true" />} <span className="max-sm:sr-only">{t(ticket.following ? 'Unfollow' : 'Follow')}</span>
                        </Button>
                    ) : null}

                    {!viaTeam && canReopen(ticket.status, isAgent, statusMode) ? (
                        <Button variant="outline" onClick={() => updateTicket.mutate({ status: 'OPEN' })} className="gap-2 max-sm:w-10 max-sm:px-0" disabled={updateTicket.isPending} title={t('Reopen')}>
                            <RotateCcw className="h-4 w-4" aria-hidden="true" /> <span className="max-sm:sr-only">{t('Reopen')}</span>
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
                                <Button variant="outline" className="gap-2 max-sm:w-10 max-sm:px-0" title={t("Withdraw")}>
                                    <Trash2 className="h-4 w-4" aria-hidden="true" /> <span className="max-sm:sr-only">{t("Withdraw")}</span>
                                </Button>
                            }
                        />
                    )}
                </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Main content */}
                <div className="lg:col-span-2 space-y-6">
                    {/* Opening request: author and original submitted content */}
                    <Card className="overflow-hidden border border-primary/15 shadow-sm">
                        <CardHeader className="flex flex-row items-center gap-3 bg-primary/5 pb-4">
                            <Avatar className="h-10 w-10 shrink-0"><AvatarFallback className="bg-primary text-primary-foreground dark:bg-[var(--primary-readable)]">{ticket.requester?.name?.split(' ').map((name: string) => name[0]).join('') || '?'}</AvatarFallback></Avatar>
                            <div className="min-w-0"><p className="text-xs text-muted-foreground">{t('Requested by')}</p><p className="break-words font-semibold text-primary dark:text-[color:var(--primary-readable)]"><PersonName person={ticket.requester} ticketId={ticket.id} hint={ticket.peopleHints?.[ticket.requesterId]} /></p><time className="text-xs text-muted-foreground" dateTime={ticket.createdAt}>{formatDateMinute(ticket.createdAt, language)}</time></div>
                        </CardHeader>
                        <CardContent className="space-y-3 p-6"><CardTitle className="flex items-center gap-2"><AlignLeft className="h-4 w-4 text-primary" aria-hidden="true" /> {t('Description')}</CardTitle>{ticket.description ? <MessageText text={ticket.description} rich={ticket.descriptionRich} images={inlineImages} onOpenImage={setViewingAttachmentId} /> : <p className="text-sm text-muted-foreground">{t('No description provided')}</p>}</CardContent>
                    </Card>

                    {/* Immutable historical form submission */}
                    {formAnswers.answers.length ? (
                        <Card className="border-0 shadow-sm">
                            <CardHeader className="pb-3">
                                <CardTitle className="flex items-center gap-2" title={formVersion}><FileText className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" /> {isAgent ? formName : t('Form answers')}</CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                {formAnswers.answers.map((answer) => (
                                    <div key={answer.id} className="flex flex-col text-sm">
                                        <span className="text-xs text-muted-foreground">{answer.label}</span>
                                        <span className="mt-0.5 whitespace-pre-wrap font-medium">{answer.text}</span>
                                    </div>
                                ))}
                            </CardContent>
                        </Card>
                    ) : null}
                    {/* Attachments */}
                    {(ticket.attachments ?? []).length > 0 && (
                        <Card className="border-0 shadow-sm">
                            <CardHeader className="pb-3">
                                <CardTitle className="flex items-center gap-2">
                                    <Paperclip className="h-4 w-4 text-primary" /> {t("Attachments (")}{activeAttachments.length})
                                </CardTitle>
                            </CardHeader>
                            <CardContent>
                                <TicketAttachments attachments={visibleAttachments} onOpen={setViewingAttachmentId} onDelete={(attachmentId) => void deleteAttachment(attachmentId)} />
                            </CardContent>
                        </Card>
                    )}

                    {/* Conversation */}
                    <Card>
                        <CardHeader className="px-3 py-4 sm:px-5">
                            <CardTitle className="flex items-center gap-2">
                                <MessageSquare className="h-4 w-4 text-primary" aria-hidden="true" /> {t("Conversation")}
                            </CardTitle>
                        </CardHeader>
                        <div className="space-y-3.5 border-y bg-muted/70 p-3 dark:bg-background sm:p-5">
                            {conversationEvents.length > 0 ? (
                                conversationEvents.map((event: any) => renderTimelineEntry(event))
                            ) : (
                                <EmptyState icon={MessageSquare} className="py-8">{t("No conversation yet.")}</EmptyState>
                            )}
                        </div>

                        <CardContent className="p-3 sm:px-5 sm:pb-4">
                            {!canReply ? <p className="rounded-lg bg-muted/50 px-4 py-3 text-sm text-muted-foreground">{t('You can read this ticket because it is shared with your team. Only its requester, support and colleagues allowed to reply can answer.')}</p> : <div className="space-y-3">
                                {isAgent && ticket.status !== 'WITHDRAWN' && (
                                    <div className="flex flex-wrap items-center gap-1">
                                        <Button type="button" variant="ghost" size="sm" aria-pressed={!isInternal}
                                            onClick={() => setIsInternal(false)} disabled={addComment.isPending}
                                            className="gap-1.5 px-2 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-accent-foreground">
                                            <Eye className="h-3.5 w-3.5" aria-hidden="true" /> {t('Public Reply')}
                                        </Button>
                                        <Button type="button" variant="ghost" size="sm" aria-pressed={isInternal}
                                            onClick={() => setIsInternal(true)} disabled={addComment.isPending}
                                            className="gap-1.5 px-2 text-xs text-muted-foreground aria-pressed:bg-amber-100 aria-pressed:font-semibold aria-pressed:text-amber-900 dark:aria-pressed:bg-amber-400/15 dark:aria-pressed:text-amber-200">
                                            <LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" /> {t('Internal Note')}
                                        </Button>
                                        <SavedRepliesMenu draft={comment} onInsert={insertIntoComment} disabled={addComment.isPending} />
                                    </div>
                                )}
                                <RichTextEditor
                                    key={isInternal ? 'internal' : 'public'}
                                    controller={commentEditor}
                                    initialContent={commentRich}
                                    ariaLabel={t(isInternal ? 'Internal note' : 'Reply')}
                                    placeholder={t(isInternal ? 'Write an internal note… Paste or drop screenshots here.' : 'Write a reply… Paste or drop screenshots here.')}
                                    disabled={addComment.isPending}
                                    tone={isInternal ? 'internal' : 'default'}
                                    onChange={(document, plain) => { setCommentRich(document); setComment(plain); }}
                                    onSubmit={() => { if (canSend) addComment.mutate(); }}
                                    onFiles={draft.pasteOrDrop}
                                    previewUrl={draft.previewUrl}
                                    tools={<>
                                        <Button type="button" variant="ghost" size="sm" className="gap-1 px-2 text-xs" onClick={() => fileInputRef.current?.click()} disabled={addComment.isPending}>
                                            <Upload className="h-3.5 w-3.5" aria-hidden="true" /> {t('Attach file')}
                                        </Button>
                                        <input
                                            ref={fileInputRef}
                                            type="file"
                                            multiple
                                            accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.rar,.7z,.txt,.csv"
                                            disabled={addComment.isPending}
                                            onChange={(event) => {
                                                draft.attach(Array.from(event.target.files ?? []));
                                                event.target.value = '';
                                            }}
                                            className="hidden"
                                        />
                                    </>}
                                    actions={
                                        <Button onClick={() => addComment.mutate()} disabled={!canSend} className={cn('h-8 gap-2', isInternal && 'bg-amber-400 text-amber-950 hover:bg-amber-500 dark:bg-amber-400 dark:hover:bg-amber-500')} size="sm">
                                            {isInternal ? <LockKeyhole className="h-3.5 w-3.5" aria-hidden="true" /> : <Send className="h-3.5 w-3.5" aria-hidden="true" />}
                                            {t(isInternal ? 'Add Note' : 'Send Reply')}
                                        </Button>
                                    }
                                />
                                {draft.files.length > 0 && (
                                    <ul aria-label={t('Attachments')} className="flex flex-wrap gap-2">
                                        {draft.files.map(({ id, file }) => (
                                            <li key={id} className="flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-background pl-2 text-xs">
                                                <Paperclip className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                                <span className="truncate">{file.name}</span>
                                                <Button type="button" size="icon" variant="ghost" className="h-7 w-7 shrink-0"
                                                    aria-label={t('Remove {name}', { name: file.name })} disabled={addComment.isPending}
                                                    onClick={() => draft.remove(id)}>
                                                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                                                </Button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                            </div>}
                        </CardContent>
                    </Card>
                </div>

                <AttachmentViewer attachments={visibleAttachments} openId={viewingAttachmentId} onOpenChange={setViewingAttachmentId} />
                {/* Sidebar */}
                <div className="space-y-4">
                    {/* Details */}
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <CardTitle className="flex items-center gap-2"><Info className="h-4 w-4 text-primary" aria-hidden="true" /> {t("Details")}</CardTitle>
                        </CardHeader>
                        <CardContent className="space-y-3"><dl className="grid gap-3 sm:max-lg:grid-cols-2">
                            <div className="text-sm">
                                <dt className="text-xs text-muted-foreground">{t("Department")}</dt>
                                <dd className="mt-0.5 font-medium">{ticket.queue?.name}</dd>
                            </div>
                            <div className="text-sm">
                                <dt className="text-xs text-muted-foreground">{t("Category")}</dt>
                                <dd className="mt-0.5 font-medium">{ticket.category?.name ?? '—'}</dd>
                            </div>
                            {ticket.tagPermissions?.visible ? (
                                <div className="text-sm">
                                    <dt className="text-xs text-muted-foreground">{t("Tags")}</dt>
                                    {ticketTags.length ? (
                                        <dd className="mt-1 flex flex-wrap gap-1">
                                            {ticketTags.map((tag) => <TagChip key={tag.id} tag={tag} size="sm" unavailable={!tagFits(tag)} hint={tagHint(tag)} />)}
                                        </dd>
                                    ) : <dd className="mt-0.5 font-medium">—</dd>}
                                </div>
                            ) : null}
                            <div className="text-sm">
                                <dt className="text-xs text-muted-foreground">{t("Requester")}</dt>
                                <dd className="mt-0.5 font-medium"><PersonName person={ticket.requester} ticketId={ticket.id} hint={ticket.peopleHints?.[ticket.requesterId]} /></dd>
                            </div>
                            <div className="text-sm">
                                <dt className="text-xs text-muted-foreground">{t("Assignees")}</dt>
                                <dd className="mt-0.5 font-medium">{assignments.length ? assignments.map((assignment: any, index: number) => (
                                    <span key={assignment.userId}>{index > 0 ? ', ' : null}<PersonName person={assignment.user} ticketId={ticket.id} hint={ticket.peopleHints?.[assignment.userId]} /></span>
                                )) : t('Unassigned')}</dd>
                            </div>
                            {formAnswers.details.map((answer) => (
                                <div key={answer.id} className="text-sm">
                                    <dt className="text-xs text-muted-foreground">{answer.label}</dt>
                                    <dd className="mt-0.5 line-clamp-2 font-medium" title={answer.text}>{answer.text}</dd>
                                </div>
                            ))}
                            {form && isAgent ? (
                                <div className="text-sm">
                                    <dt className="text-xs text-muted-foreground">{t("Ticket form")}</dt>
                                    <dd className="mt-0.5 font-medium" title={`${formName} · ${formVersion}`}>{formName}</dd>
                                </div>
                            ) : null}
                            <div className="text-sm">
                                <dt className="text-xs text-muted-foreground">{t("Created")}</dt>
                                <dd className="mt-0.5 font-medium">{formatDateMinute(ticket.createdAt, language)}</dd>
                            </div>
                            <div className="text-sm">
                                <dt className="text-xs text-muted-foreground">{t("Updated")}</dt>
                                <dd className="mt-0.5 font-medium">{formatDateMinute(ticket.updatedAt, language)}</dd>
                            </div>
                            {ticket.dueAt && (
                                <div className="text-sm">
                                    <dt className="text-xs text-muted-foreground">{t("Due")}</dt>
                                    <dd className={`mt-0.5 font-medium ${ticket.slaInfo?.resolutionBreached ? 'text-destructive' : ''}`}>
                                        {formatDateMinute(ticket.dueAt, language)}
                                    </dd>
                                </div>
                            )}
                        </dl>
                            <TicketTeams ticketId={ticket.id} teams={ticket.teams ?? []} isRequester={isRequester} />
                        </CardContent>
                    </Card>
                    {/* Actions */}
                    {isAgent && ticket.status !== 'WITHDRAWN' && (
                        <Card className="border-0 shadow-sm">
                            <CardHeader className="pb-3">
                                <CardTitle className="flex items-center gap-2">
                                    <Shield className="h-4 w-4 text-primary" /> {t("Actions")}
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-3">
                                <div className="space-y-2">
                                    <label className="text-xs font-medium text-muted-foreground">{t("Status")}</label>
                                    <Select
                                        value={statusChoice(ticket.status, statusMode)}
                                        onValueChange={(v) => updateTicket.mutate({ status: v })}
                                    >
                                        <SelectTrigger aria-label={t("Status")}>
                                            <span><StatusBadge value={ticket.status} /></span>
                                        </SelectTrigger>
                                        <SelectContent>
                                            {STATUS_CHOICES[statusMode].map((s) => (
                                                <SelectItem key={s} value={s}>
                                                    <StatusBadge value={s} />
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div className="space-y-3">
                                    <label className="text-xs font-medium text-muted-foreground">{t("Assignees")}</label>
                                    {assignments.length === 0 ? <p className="text-sm text-muted-foreground">{t("Unassigned")}</p> : (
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
                                        <SelectTrigger aria-label={t("Priority")}>
                                            <span><PriorityBadge value={ticket.priority} /></span>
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
                                    <ChoiceSelect aria-label={t("Category")}
                                        value={ticket.categoryId ?? 'none'}
                                        onChange={(v) => updateTicket.mutate({ categoryId: v === 'none' ? null : v })}
                                        options={[
                                            ...(ticket.canLeaveUncategorized || !ticket.categoryId ? [{ value: 'none', label: t("No category") }] : []),
                                            // The current category may be archived, or no longer offered for other tickets.
                                            ...(ticket.category && !(categories ?? []).some((cat: any) => cat.id === ticket.categoryId) ? [{ value: ticket.categoryId, label: ticket.category.name }] : []),
                                            ...(categories ?? []).map((cat: any) => ({ value: cat.id, label: cat.name })),
                                        ]} />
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
                                        {unavailableTagCount > 0 ? <p className="text-xs text-muted-foreground">{t('Dashed tags do not apply to this department or category any more. They stay until you remove them.')}</p> : null}
                                    </div>
                                ) : null}

                                {/* Escalate button */}
                                {ticket.status !== 'CLOSED' && ticket.status !== 'RESOLVED' && ticket.status !== 'WITHDRAWN' && (
                                    <Dialog open={escalateOpen} onOpenChange={setEscalateOpen}>
                                        <DialogTrigger asChild>
                                            <Button variant="outline" className="w-full gap-2">
                                                <ArrowUpCircle className="h-4 w-4" aria-hidden="true" />
                                                {t("Escalate Ticket")}{ticket.escalationLevel > 0 ? t(' (Currently L{level})', { level: ticket.escalationLevel }) : ''}
                                            </Button>
                                        </DialogTrigger>
                                        <DialogContent>
                                            <DialogHeader><DialogTitle>{t("Escalate Ticket")}</DialogTitle></DialogHeader>
                                            <div className="space-y-4">
                                                <div className="space-y-2">
                                                    <Label>{t("Escalate To (optional)")}</Label>
                                                    <Select value={escalateToId} onValueChange={setEscalateToId}>
                                                        <SelectTrigger aria-label={t("Escalate To (optional)")}><SelectValue placeholder={t("Select agent/admin")} /></SelectTrigger>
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
                                                <Button onClick={() => escalateTicket.mutate()}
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

                    {viaTeam ? null : <TicketReminders ticketId={id} status={ticket.status} />}

                    {/* Collapsible audit timeline */}
                    <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <button
                                type="button"
                                className="flex w-full items-center justify-between gap-3 text-left"
                                onClick={() => setTimelineOpen((open) => !open)}
                                aria-expanded={timelineOpen}
                            >
                                <CardTitle className="flex items-center gap-2">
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
                                    <EmptyState icon={MessageSquare} className="py-8">{t("No status, priority, assignment, or escalation events yet.")}</EmptyState>
                                )}
                            </CardContent>
                        )}
                    </Card>

                    {/* Watchers. A team member has the Follow button instead. */}
                    {viaTeam ? null : <Card className="border-0 shadow-sm">
                        <CardHeader className="pb-3">
                            <CardTitle className="flex items-center gap-2">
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
                    </Card>}
                </div>
            </div>
        </div>
    );
}
