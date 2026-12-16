/** Value of each feature while no Super Admin has changed it. */
export const FEATURE_FLAGS = {
    feature_attachments_enabled: true,
    feature_dashboard_links_enabled: true,
    feature_external_api_enabled: false,
    feature_webhooks_enabled: false,
    feature_organizations_enabled: false,
    /** Requesters already see how many tickets they filed on their profile. */
    feature_requester_statistics_enabled: false,
    feature_teams_enabled: false,
} as const;

export type FeatureFlagKey = keyof typeof FEATURE_FLAGS;
