import { redirect } from 'next/navigation';
import { UsersTabs } from '@/components/admin/users-tabs';
import { auth } from '@/lib/auth';
import { getFeatureFlag } from '@/lib/feature-flags';

export default async function UsersLayout({
    children,
}: {
    children: React.ReactNode;
}) {
    const session = await auth();
    if (session?.user?.role !== 'SUPER_ADMIN') redirect('/admin/departments');
    if (!await getFeatureFlag('feature_teams_enabled')) return children;
    return <><UsersTabs />{children}</>;
}
