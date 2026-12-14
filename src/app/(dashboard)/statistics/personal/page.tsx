import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { isAgentRole } from '@/lib/permissions';
import { StatisticsPage } from '@/components/statistics/statistics-page';

export default async function PersonalPerformancePage() {
    const session = await auth();
    if (!session?.user || !isAgentRole(session.user.role)) redirect('/statistics');
    return <StatisticsPage report="personal" />;
}
