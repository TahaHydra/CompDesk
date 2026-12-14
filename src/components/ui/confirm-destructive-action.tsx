'use client';

import type { ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { useLanguage } from '@/components/providers/language-provider';
import { cn } from '@/lib/utils';

interface ConfirmDestructiveActionProps {
    /** Omit it and pass `open` when the action starts from a menu, whose items disappear once chosen. */
    trigger?: ReactNode;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    title: string;
    description: ReactNode;
    onConfirm: () => void;
    confirmLabel?: string;
    cancelLabel?: string;
    pendingLabel?: string;
    pending?: boolean;
    disabled?: boolean;
    actionClassName?: string;
}

export function ConfirmDestructiveAction({
    trigger,
    open,
    onOpenChange,
    title,
    description,
    onConfirm,
    confirmLabel,
    cancelLabel,
    pendingLabel,
    pending = false,
    disabled = false,
    actionClassName,
}: ConfirmDestructiveActionProps) {
    const { t } = useLanguage();
    return (
        <AlertDialog open={open} onOpenChange={onOpenChange}>
            {trigger ? (
                <AlertDialogTrigger asChild disabled={disabled || pending}>
                    {trigger}
                </AlertDialogTrigger>
            ) : null}
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle className="flex items-center gap-2">
                        <AlertTriangle className="h-5 w-5 text-destructive" />
                        {title}
                    </AlertDialogTitle>
                    <AlertDialogDescription>{description}</AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={pending}>{cancelLabel ?? t('Cancel')}</AlertDialogCancel>
                    <AlertDialogAction
                        className={cn('bg-destructive text-destructive-foreground hover:bg-destructive/90', actionClassName)}
                        disabled={pending}
                        onClick={onConfirm}
                    >
                        {pending ? pendingLabel ?? t('Deleting…') : confirmLabel ?? t('Yes, delete')}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
