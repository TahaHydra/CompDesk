const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A GUID in lowercase, or null for anything that is not a well-formed GUID. */
export function parseEntraGuid(value: unknown): string | null {
    return typeof value === 'string' && GUID.test(value) ? value.toLowerCase() : null;
}

export interface EntraLinkCandidate {
    id: string;
    isActive: boolean;
    entraObjectId: string | null;
    /** The user's existing `microsoft-entra-id` account rows. */
    accounts: { providerAccountId: string }[];
}

export type EntraLinkRefusal =
    | 'account_deactivated'
    | 'entra_object_id_ambiguous'
    | 'entra_object_id_owned_by_another_user'
    | 'entra_identity_already_linked'
    | 'entra_tenant_unverified';

export type EntraObjectIdLinkDecision =
    | { action: 'none' }
    | { action: 'link'; userId: string }
    | { action: 'refuse'; reason: EntraLinkRefusal; userId?: string };

export interface EntraObjectIdLinkInput {
    provider: string;
    role: 'active' | 'migration';
    /** Claims of the verified ID token; only `oid` and `tid` are read. */
    claims: Record<string, unknown> | null | undefined;
    /** The tenant the running provider is pinned to. */
    tenantId: string | undefined;
    providerAccountId: string;
    /** Users whose stored object ID was found for the `oid` claim. */
    candidates: EntraLinkCandidate[];
    sessionUserId?: string | null;
}

/**
 * Decides what a Microsoft sign-in without a stored account binding may do when a user carries the
 * token's Entra object ID (for example a user imported from GLPI). The object ID is issued by Entra
 * and cannot be edited by the user; e-mail, name and UPN are never part of the decision.
 */
export function decideEntraObjectIdLink(input: EntraObjectIdLinkInput): EntraObjectIdLinkDecision {
    const objectId = input.provider === 'microsoft-entra-id' ? parseEntraGuid(input.claims?.oid) : null;
    if (!objectId) return { action: 'none' };
    const matches = input.candidates.filter((user) => parseEntraGuid(user.entraObjectId) === objectId);
    if (matches.length === 0) return { action: 'none' };
    if (matches.length > 1) return { action: 'refuse', reason: 'entra_object_id_ambiguous' };
    const [user] = matches;
    if (!user.isActive) return { action: 'refuse', reason: 'account_deactivated', userId: user.id };
    // The signed-in owner keeps Auth.js's own session-based linking, including re-linking after the
    // tenant or application changed.
    if (input.sessionUserId === user.id) return { action: 'none' };
    if (input.sessionUserId) return { action: 'refuse', reason: 'entra_object_id_owned_by_another_user', userId: user.id };
    // A migration target only links from an authenticated session.
    if (input.role !== 'active') return { action: 'none' };
    if (user.accounts.some((account) => account.providerAccountId !== input.providerAccountId)) {
        return { action: 'refuse', reason: 'entra_identity_already_linked', userId: user.id };
    }
    // Object IDs are only unique within a tenant, so the token must come from the pinned one.
    const tenant = parseEntraGuid(input.tenantId?.trim());
    if (!tenant || parseEntraGuid(input.claims?.tid) !== tenant) return { action: 'refuse', reason: 'entra_tenant_unverified', userId: user.id };
    return { action: 'link', userId: user.id };
}

/** The spellings of an object ID to look up exactly: lowercase, uppercase and the claim as sent. */
export function entraObjectIdForms(objectId: string, claim: unknown): string[] {
    const forms = [objectId, objectId.toUpperCase()];
    if (typeof claim === 'string' && !forms.includes(claim)) forms.push(claim);
    return forms;
}
