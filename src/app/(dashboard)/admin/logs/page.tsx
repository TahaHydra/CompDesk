'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { FileText, Mail } from 'lucide-react';
import { AuditActivity } from '@/components/admin/audit-activity';
import { EmailActivity } from '@/components/admin/email-activity';
import { PageHeader } from '@/components/layout/page-header';
import { useLanguage } from '@/components/providers/language-provider';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

export default function AdminLogsPage() {
    const { t } = useLanguage();
    const router = useRouter();
    const view = useSearchParams().get('view') === 'email' ? 'email' : 'activity';

    return (
        <div className="space-y-5">
            <PageHeader icon={FileText} title={t('Logs')} />
            <Tabs value={view} onValueChange={(value) => router.push(value === 'email' ? '/admin/logs?view=email' : '/admin/logs', { scroll: false })}>
                <TabsList aria-label={t('Log type')}>
                    <TabsTrigger value="activity" className="gap-1.5"><FileText className="h-4 w-4" aria-hidden="true" />{t('Activity')}</TabsTrigger>
                    <TabsTrigger value="email" className="gap-1.5"><Mail className="h-4 w-4" aria-hidden="true" />{t('Email')}</TabsTrigger>
                </TabsList>
                <TabsContent value="activity" className="mt-4"><AuditActivity /></TabsContent>
                <TabsContent value="email" className="mt-4"><EmailActivity /></TabsContent>
            </Tabs>
        </div>
    );
}
