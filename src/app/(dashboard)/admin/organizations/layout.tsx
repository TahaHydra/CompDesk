import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { getFeatureFlag } from '@/lib/feature-flags';

export default async function OrganizationsLayout({ children }: { children: React.ReactNode }) {
    const session = await auth();
    if (session?.user?.role !== 'SUPER_ADMIN') redirect('/admin/departments');
    if (!await getFeatureFlag('feature_organizations_enabled')) redirect('/admin/settings?tab=features');
    return children;
}
