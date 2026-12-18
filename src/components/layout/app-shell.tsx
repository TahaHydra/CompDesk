'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useSession, signOut } from 'next-auth/react';
import type { Session } from 'next-auth';
import type { LucideIcon } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { cn } from '@/lib/utils';
import { localizedBrandingText } from '@/lib/branding-schema';
import { formatRole } from '@/lib/ticket-display';
import { notificationText } from '@/lib/notification-text';
import { useStatusMode } from '@/components/providers/status-mode-provider';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/use-toast';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
    LayoutDashboard,
    ChartColumn,
    Ticket,
    Plus,
    Inbox,
    Settings,
    Users,
    Building2,
    FolderKanban,
    Tags,
    Tag,
    FileText,
    Shield,
    LogOut,
    ChevronLeft,
    Menu,
    Search,
    Bell,
    MessageSquare,
    ArrowRightLeft,
    UserCheck,
    CheckCircle2,
    AlertTriangle,
    BookOpen,
    Info,
    Github,
} from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import Image from 'next/image';
import { Input } from '@/components/ui/input';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { BrandLogo, CompDeskLink } from '@/components/branding/brand-logo';
import { AboutDialog } from '@/components/layout/about-dialog';
import { UpdateDialog, UpdateFooterControl } from '@/components/layout/update-dialog';
import { UpdateProvider } from '@/components/providers/update-provider';
import { useBranding } from '@/components/providers/branding-provider';
import { useLanguage } from '@/components/providers/language-provider';
import { installInteractionLockGuard } from '@/lib/browser-interaction';
import { formatDistanceToNow } from 'date-fns';
import { fr } from 'date-fns/locale';

interface NotificationItem {
    id: string;
    type: string;
    content: string | null;
    createdAt: string;
    unread: boolean;
    userName: string;
    ticketId: string;
    ticketKey: string;
    ticketTitle: string;
}

type NotificationFeed = { items: NotificationItem[]; unreadCount: number };

interface NavigationItem {
    href: string;
    label: string;
    icon: LucideIcon;
    roles?: string[];
}

const navItems: NavigationItem[] = [
    { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] },
    { href: '/tickets', label: 'Tickets', icon: Ticket, roles: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] },
    { href: '/tickets/new', label: 'New Ticket', icon: Plus, roles: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] },
    { href: '/queue', label: 'Department Inbox', icon: Inbox, roles: ['AGENT', 'ADMIN', 'SUPER_ADMIN'] },
    { href: '/statistics', label: 'Statistics', icon: ChartColumn, roles: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] },
    { href: '/help', label: 'Help Center', icon: BookOpen, roles: ['USER', 'AGENT', 'ADMIN', 'SUPER_ADMIN'] },
];

const adminItems: NavigationItem[] = [
    { href: '/admin/organizations', label: 'Organizations', icon: Building2, roles: ['SUPER_ADMIN'] },
    { href: '/admin/departments', label: 'Departments', icon: FolderKanban, roles: ['ADMIN', 'SUPER_ADMIN'] },
    { href: '/admin/categories', label: 'Categories', icon: Tags, roles: ['ADMIN', 'SUPER_ADMIN'] },
    { href: '/admin/templates', label: 'Ticket Templates', icon: FileText, roles: ['ADMIN', 'SUPER_ADMIN'] },
    { href: '/admin/tags', label: 'Tags', icon: Tag, roles: ['ADMIN', 'SUPER_ADMIN'] },
    { href: '/admin/users', label: 'Users', icon: Users, roles: ['SUPER_ADMIN'] },
    { href: '/admin/help', label: 'Help Content', icon: BookOpen, roles: ['ADMIN', 'SUPER_ADMIN'] },
    { href: '/admin/logs', label: 'Logs', icon: FileText, roles: ['SUPER_ADMIN'] },
    { href: '/admin/settings', label: 'Settings', icon: Settings, roles: ['SUPER_ADMIN'] },
];

const notificationIcon = (type: string) => {
    switch (type) {
        case 'REMINDER': return <Bell className="h-4 w-4 text-primary" />;
        case 'COMMENT': case 'INTERNAL_NOTE': return <MessageSquare className="h-4 w-4 text-blue-500" />;
        case 'STATUS_CHANGE': return <ArrowRightLeft className="h-4 w-4 text-amber-500" />;
        case 'ASSIGNMENT_CHANGE': return <UserCheck className="h-4 w-4 text-indigo-500" />;
        case 'ESCALATED': return <AlertTriangle className="h-4 w-4 text-red-500" />;
        case 'CREATED': return <Plus className="h-4 w-4 text-green-500" />;
        default: return <CheckCircle2 className="h-4 w-4 text-muted-foreground" />;
    }
};

export default function AppShell({
    children,
    initialSession,
    version,
    organizationsEnabled = false,
    statisticsEnabled = true,
}: {
    children: React.ReactNode;
    initialSession: Session;
    version: string;
    organizationsEnabled?: boolean;
    /** Off for requesters unless a Super Admin shows them the page. */
    statisticsEnabled?: boolean;
}) {
    const { data: clientSession, status } = useSession();
    const branding = useBranding();
    const { t, language } = useLanguage();
    const { mode: statusMode } = useStatusMode();
    const pathname = usePathname();
    const router = useRouter();
    const queryClient = useQueryClient();
    // Never downgrade a temporarily unavailable client session to USER.
    // The server-validated session remains authoritative until a refresh
    // restores the client session or redirects an expired login.
    const session = clientSession?.user?.role ? clientSession : initialSession;
    // collapsed = desktop rail collapse; mobileOpen = off-canvas drawer on phones/tablets
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [notifOpen, setNotifOpen] = useState(false);
    const [aboutOpen, setAboutOpen] = useState(false);
    const openAboutAfterMenu = useRef(false);
    const accountMenuButton = useRef<HTMLButtonElement>(null);

    const userRole = session.user.role;
    const showProjectLinks = branding.projectLinks === 'staff' ? userRole !== 'USER' : branding.projectLinks !== 'nobody';
    const isAdminUser = userRole === 'ADMIN' || userRole === 'SUPER_ADMIN';
    const initials = session?.user?.name?.split(' ').map(n => n[0]).join('').toUpperCase() ?? '?';

    // Close the mobile drawer whenever the route changes. We deliberately do NOT
    // refresh the session here: next-auth's `update` is re-created whenever the
    // session or its loading flag changes, so depending on it — and calling it —
    // creates a refetch/re-render loop that saturates the main thread and makes
    // every control stop responding a few seconds after load. The SessionProvider
    // already refreshes on an interval and on window focus.
    useEffect(() => {
        setMobileOpen(false);
    }, [pathname]);

    // A modal layer (dialog, alert dialog, modal select) interrupted by client
    // navigation or Edge's back/forward cache can leave `pointer-events: none`
    // on <body> after it disappears, which silently kills every click on the
    // page. The guard watches the body style and self-heals on the next frame
    // whenever that lock leaks, while leaving genuine open modals untouched.
    useEffect(() => installInteractionLockGuard(window), []);

    useEffect(() => {
        if (status === 'unauthenticated') {
            router.refresh();
        }
    }, [router, status]);

    useEffect(() => {
        if (!mobileOpen) return;
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setMobileOpen(false);
        };
        document.addEventListener('keydown', closeOnEscape);
        return () => document.removeEventListener('keydown', closeOnEscape);
    }, [mobileOpen]);
    // Lock body scroll while the mobile drawer is open
    useEffect(() => {
        if (mobileOpen) {
            document.body.style.overflow = 'hidden';
            return () => { document.body.style.overflow = ''; };
        }
    }, [mobileOpen]);

    const notificationKey = ['notifications', session.user.id];
    const { data: notifications } = useQuery<NotificationFeed>({
        queryKey: notificationKey,
        queryFn: async ({ signal }) => {
            const res = await fetch('/api/notifications', { signal });
            if (!res.ok) throw new Error('Failed to load notifications');
            return res.json();
        },
        refetchInterval: 30000,
        enabled: !!session?.user,
    });

    const markRead = useMutation({
        mutationKey: notificationKey,
        mutationFn: async (item: NotificationItem | null) => {
            const response = await fetch('/api/notifications', item ? {
                method: 'PATCH',
                keepalive: true,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: item.id, kind: item.type === 'REMINDER' ? 'reminder' : 'event' }),
            } : { method: 'POST' });
            if (!response.ok) throw new Error('Failed to mark notification as read');
        },
        onMutate: async (item) => {
            await queryClient.cancelQueries({ queryKey: notificationKey });
            queryClient.setQueryData<NotificationFeed>(notificationKey, (feed) => {
                if (!feed) return feed;
                let unreadCount = feed.unreadCount;
                const items = feed.items.map((row) => {
                    if (!row.unread || (item && (row.id !== item.id || row.type !== item.type))) return row;
                    unreadCount--;
                    return { ...row, unread: false };
                });
                // The server count includes unread items older than the 20 shown in the menu.
                return { items, unreadCount: item ? Math.max(0, unreadCount) : 0 };
            });
        },
        onError: () => toast({ title: t('Could not mark notifications as read'), variant: 'destructive' }),
        onSettled: () => {
            if (queryClient.isMutating({ mutationKey: notificationKey }) === 1) {
                return queryClient.invalidateQueries({ queryKey: notificationKey });
            }
        },
    });

    const openNotification = (item: NotificationItem) => {
        setNotifOpen(false);
        if (item.unread) markRead.mutate(item);
    };

    const unreadCount = notifications?.unreadCount ?? 0;

    // The longest address that matches, so that one entry is lit on `/tickets/new` and not also `/tickets`.
    const activeHref = [...navItems, ...adminItems].map((item) => item.href)
        .filter((href) => pathname === href || pathname.startsWith(href + '/')).sort((left, right) => right.length - left.length)[0];
    const isActive = (href: string) => href === activeHref;

    // Primary navigation deliberately uses native anchors. The App Router can be
    // left in a stale client state after a standalone rebuild or Edge back/forward
    // restore; a native navigation always requests the current server document and
    // still preserves modifier-click and open-in-new-tab browser behavior.
    const NavLink = ({ item, active }: { item: NavigationItem; active: boolean }) => (
        <a
            href={item.href}
            title={item.label}
            onClick={() => setMobileOpen(false)}
            aria-current={active ? 'page' : undefined}
            className={cn(
                'group relative flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm font-medium transition-colors duration-200 max-lg:min-h-10',
                active
                    ? 'bg-primary/10 text-primary'
                    : 'text-foreground/90 hover:bg-accent hover:text-accent-foreground'
            )}
        >
            {active && (
                <span className="absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-primary" />
            )}
            {/* Only the icons are grey, so that a long menu still reads as words. */}
            <item.icon strokeWidth={1.75} className={cn('h-4 w-4 shrink-0', !active && 'text-muted-foreground group-hover:text-accent-foreground', collapsed && 'lg:mx-auto lg:h-5 lg:w-5')} />
            <span className={cn('truncate', collapsed && 'lg:hidden')}>{item.label}</span>
        </a>
    );
    return (
        <UpdateProvider role={userRole} userId={session.user.id} version={version}>
        <div className="fixed inset-0 flex overflow-hidden bg-background">
            {/* Backdrop for mobile drawer */}
            {mobileOpen && (
                <div
                    className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-sm lg:hidden animate-fade-in"
                    onClick={() => setMobileOpen(false)}
                    aria-hidden="true"
                />
            )}

            {/* Sidebar — off-canvas drawer on mobile, collapsible rail on desktop */}
            <aside
                id="primary-navigation"
                aria-label={t('Primary navigation')}
                className={cn(
                    'fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r bg-card transition-transform duration-300 ease-in-out',
                    'lg:static lg:z-auto lg:translate-x-0 lg:transition-[width]',
                    mobileOpen ? 'translate-x-0 shadow-2xl' : '-translate-x-full',
                    collapsed ? 'lg:w-16' : 'lg:w-60'
                )}
            >
                {/* Logo */}
                <Link href="/" className={cn('flex h-16 items-center gap-3 border-b px-4 transition-colors hover:bg-accent/50', collapsed && 'lg:justify-center')}>
                    {branding.showNavigationLogo !== false ? <BrandLogo compact={collapsed} decorative className="h-9 w-9 shrink-0 rounded-xl shadow-md shadow-primary/25" /> : collapsed ? (
                        <span className="hidden font-display text-lg font-bold text-primary lg:inline" aria-hidden="true">{branding.shortApplicationName.charAt(0)}</span>
                    ) : null}
                    <div className={cn('min-w-0', collapsed && 'lg:sr-only')}>
                        <p className="truncate text-lg font-bold leading-tight gradient-text">{branding.shortApplicationName}</p>
                        <p className="-mt-0.5 truncate text-xs uppercase tracking-widest text-muted-foreground">{localizedBrandingText('subtitle', branding.subtitle, t)}</p>
                    </div>
                </Link>

                {/* Nav */}
                <ScrollArea type="auto" className="min-h-0 flex-1 px-2 [&>[data-radix-scroll-area-viewport]>div]:py-3">
                    <nav className="space-y-0.5">
                        {navItems
                            .filter((item) => item.roles?.includes(userRole) && (statisticsEnabled || item.href !== '/statistics'))
                            .map((item) => (
                                <NavLink key={item.href} item={{ ...item, label: t(item.label) }} active={isActive(item.href)} />
                            ))}
                    </nav>

                    {isAdminUser && (
                        <>
                            <Separator className="my-2.5" />
                            <p className={cn(
                                'mb-1 px-2.5 text-xs font-medium text-primary',
                                collapsed && 'lg:hidden'
                            )}>
                                {t('Administration')}
                            </p>
                            <nav className="space-y-0.5">
                                {adminItems.filter((item) => item.roles?.includes(userRole) && (organizationsEnabled || item.href !== '/admin/organizations')).map((item) => (
                                    <NavLink key={item.href} item={{ ...item, label: t(item.label) }} active={isActive(item.href)} />
                                ))}
                            </nav>
                        </>
                    )}
                </ScrollArea>

                {/* Updates and project links */}
                {showProjectLinks ? (
                    <div className={cn('shrink-0 border-t px-3 py-3', collapsed ? 'flex flex-col items-center gap-2' : 'space-y-1')}>
                        <UpdateFooterControl sidebarCollapsed={collapsed} />
                        <div className={cn('flex items-center text-xs font-medium text-muted-foreground', collapsed ? 'flex-col gap-2' : 'gap-1.5')}>
                            <a
                                href="https://xhydra.fr"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 transition-colors hover:text-primary"
                                aria-label={collapsed ? `${t('Built by xHydra')} — xhydra.fr` : undefined}
                            >
                                <Image src="/brand/xhydra-mark-black.png" alt="" aria-hidden="true" width={12} height={12} className="dark:hidden" />
                                <Image src="/brand/xhydra-mark-white.png" alt="" aria-hidden="true" width={12} height={12} className="hidden dark:block" />
                                {!collapsed && <span>{t('Built by xHydra')}</span>}
                            </a>
                            {!collapsed && <span aria-hidden="true">·</span>}
                            <a
                                href="https://github.com/TahaHydra/CompDesk"
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 transition-colors hover:text-primary"
                                aria-label={collapsed ? t('GitHub — github.com/TahaHydra/CompDesk') : undefined}
                            >
                                <Github className="h-3 w-3 shrink-0" aria-hidden="true" />
                                {!collapsed && <span>GitHub</span>}
                            </a>
                        </div>
                    </div>
                ) : (
                    <div className={cn('shrink-0 border-t p-3', collapsed && 'lg:hidden')}><CompDeskLink /></div>
                )}

                {/* Collapse button — desktop only */}
                <button
                    onClick={() => setCollapsed(!collapsed)}
                    aria-label={t(collapsed ? 'Expand sidebar' : 'Collapse sidebar')}
                    className="absolute -right-3 top-20 hidden h-6 w-6 items-center justify-center rounded-full border bg-background shadow-sm transition-colors hover:bg-accent lg:flex"
                >
                    <ChevronLeft className={cn('h-3 w-3 transition-transform', collapsed && 'rotate-180')} />
                </button>
            </aside>

            {/* Main content */}
            <div className="flex flex-1 flex-col overflow-hidden">
                {/* Top bar */}
                <header className="flex h-16 shrink-0 items-center justify-between gap-2 border-b bg-card/70 px-3 backdrop-blur-md sm:px-6">
                    <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-4">
                        <button
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground lg:hidden"
                            onClick={() => setMobileOpen(true)}
                            aria-label={t('Open menu')}
                            aria-controls="primary-navigation"
                            aria-expanded={mobileOpen}
                        >
                            <Menu className="h-5 w-5" />
                        </button>
                        <div className="relative w-full max-w-xs sm:max-w-sm">
                            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                            <Input
                                type="search"
                                placeholder={t('Search tickets...')}
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                className="h-9 w-full bg-muted/60 pl-9"
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && searchQuery.trim()) {
                                        router.push(`/tickets?search=${encodeURIComponent(searchQuery.trim())}`);
                                    }
                                }}
                            />
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 sm:gap-2">
                        <ThemeToggle />
                        <Popover open={notifOpen} onOpenChange={setNotifOpen}>
                            <PopoverTrigger asChild>
                                <Button variant="ghost" size="icon" className="relative" aria-label={t('Notifications')}>
                                    <Bell className="h-5 w-5" />
                                    {unreadCount > 0 && (
                                        <span className="absolute right-1.5 top-1.5 flex h-2 w-2">
                                            <span className="absolute inline-flex h-full w-full animate-pulse-dot rounded-full bg-red-500" />
                                            <span className="relative inline-flex h-2 w-2 rounded-full bg-red-500" />
                                        </span>
                                    )}
                                </Button>
                            </PopoverTrigger>
                            <PopoverContent align="end" collisionPadding={8} className="w-[min(24rem,calc(100vw-1rem))] p-0">
                                <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                        <h3 className="text-sm font-semibold">{t('Notifications')}</h3>
                                        {unreadCount > 0 ? <span className="rounded-full bg-primary px-1.5 text-xs font-semibold leading-5 text-primary-foreground">{unreadCount > 99 ? '99+' : unreadCount}</span> : null}
                                    </div>
                                    {unreadCount > 0 && (
                                        <Button variant="ghost" size="sm" className="shrink-0 text-xs text-primary" onClick={() => markRead.mutate(null)}>
                                            {t('Mark all as read')}
                                        </Button>
                                    )}
                                </div>
                                {/* A plain scroller: ScrollArea's table-layout viewport lets long lines grow past the panel instead of truncating. */}
                                <div className="max-h-[min(24rem,70vh)] overflow-y-auto overscroll-contain">
                                    {(!notifications?.items || notifications.items.length === 0) ? (
                                        <div className="flex flex-col items-center justify-center py-10 text-center">
                                            <Bell className="mb-2 h-8 w-8 text-muted-foreground/40" />
                                            <p className="text-sm text-muted-foreground">{t('No notifications yet')}</p>
                                            <p className="mt-1 text-xs text-muted-foreground/70">{t('Activity on your tickets will show up here')}</p>
                                        </div>
                                    ) : (
                                        <div className="divide-y">
                                            {notifications.items.map((n) => {
                                                const { title, detail } = notificationText(n, t, language, statusMode);
                                                return (
                                                    <Link
                                                        key={`${n.type}-${n.id}`}
                                                        href={`/tickets/${n.ticketId}`}
                                                        onClick={() => openNotification(n)}
                                                        onAuxClick={(event) => { if (event.button === 1) openNotification(n); }}
                                                        className={cn('flex items-start gap-3 px-4 py-3 transition-colors hover:bg-muted/50 focus-visible:bg-muted/50 focus-visible:outline-none', n.unread && 'bg-primary/[0.05]')}
                                                    >
                                                        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted">{notificationIcon(n.type)}</span>
                                                        <div className="min-w-0 flex-1">
                                                            <div className="flex items-center gap-2">
                                                                <p className="min-w-0 flex-1 truncate text-sm font-medium">{title}</p>
                                                                {n.unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-primary" role="img" aria-label={t('Unread')} /> : null}
                                                            </div>
                                                            <p className="truncate text-xs text-foreground/80"><span className="font-mono">{n.ticketKey}</span> · {n.ticketTitle}</p>
                                                            {detail ? <p className="mt-0.5 line-clamp-2 break-words text-xs text-muted-foreground">{detail}</p> : null}
                                                            <p className="mt-1 truncate text-xs text-muted-foreground/70">
                                                                {n.userName} · {formatDistanceToNow(new Date(n.createdAt), { addSuffix: true, locale: language === 'fr' ? fr : undefined })}
                                                            </p>
                                                        </div>
                                                    </Link>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </PopoverContent>
                        </Popover>

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button ref={accountMenuButton} variant="ghost" className="flex h-auto items-center gap-2 p-1.5">
                                    <Avatar className="h-8 w-8">
                                        <AvatarFallback className="brand-gradient text-xs text-white">
                                            {initials}
                                        </AvatarFallback>
                                    </Avatar>
                                    <div className="hidden text-left sm:block">
                                        <p className="max-w-[140px] truncate text-sm font-medium leading-tight">{session?.user?.name}</p>
                                        <p className="text-xs text-muted-foreground">{formatRole(userRole, language)}</p>
                                    </div>
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-56" onCloseAutoFocus={(event) => {
                                if (!openAboutAfterMenu.current) return;
                                // Give the dialog focus only after the closing menu releases it.
                                event.preventDefault();
                                openAboutAfterMenu.current = false;
                                setAboutOpen(true);
                            }}>
                                <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{session?.user?.email}</DropdownMenuLabel>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem asChild className="cursor-pointer">
                                    <Link href="/profile" className="flex w-full items-center">
                                        <Shield className="mr-2 h-4 w-4" /> {t('Profile')}
                                    </Link>
                                </DropdownMenuItem>
                                {/* Staff keep the window: it also shows the version, the updates and the license. */}
                                {showProjectLinks || userRole !== 'USER' ? (
                                    <DropdownMenuItem className="cursor-pointer" onSelect={() => { openAboutAfterMenu.current = true; }}>
                                        <Info className="mr-2 h-4 w-4" /> {t('About')}
                                    </DropdownMenuItem>
                                ) : null}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    onSelect={(event) => {
                                        // Take signout off Radix's select/focus-return path and send
                                        // it straight to the sign-in page. The default callbackUrl is
                                        // the current protected route, which bounces through an extra
                                        // redirect and makes the first click look like it did nothing.
                                        event.preventDefault();
                                        void signOut({ callbackUrl: '/auth/signin' });
                                    }}
                                    className="cursor-pointer"
                                >
                                    <LogOut className="mr-2 h-4 w-4" />
                                    <span>{t('Sign out')}</span>
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </header>

                {/* Page content */}
                <main className="flex-1 overflow-y-auto">
                    <div className="container max-w-7xl py-6 md:py-8">
                        {children}
                    </div>
                </main>
            </div>
            <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} onReturnFocus={() => accountMenuButton.current?.focus()} version={version} />
            <UpdateDialog />
        </div>
        </UpdateProvider>
    );
}
