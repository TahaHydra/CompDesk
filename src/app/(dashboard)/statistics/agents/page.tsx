import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { isAdminRole } from '@/lib/permissions';
import { StatisticsPage } from '@/components/statistics/statistics-page';

export default async function AgentComparisonPage() {
    const session = await auth();
    if (!session?.user || !isAdminRole(session.user.role)) redirect('/statistics');
    return <StatisticsPage report="agents" />;
}
