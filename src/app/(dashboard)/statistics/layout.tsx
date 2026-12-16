import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { getFeatureFlag } from '@/lib/feature-flags';
import { isAgentRole } from '@/lib/permissions';

export default async function StatisticsLayout({ children }: { children: React.ReactNode }) {
    const session = await auth();
    if (!session?.user) redirect('/auth/signin');
    if (!isAgentRole(session.user.role) && !await getFeatureFlag('feature_requester_statistics_enabled')) redirect('/profile');
    return children;
}
