import { redirect } from 'next/navigation';
import { TeamsPage } from '@/components/admin/teams-page';
import { getFeatureFlag } from '@/lib/feature-flags';

export default async function Page() {
    if (!await getFeatureFlag('feature_teams_enabled')) redirect('/admin/settings?tab=features');
    return <TeamsPage />;
}
