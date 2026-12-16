import { decideEntraObjectIdLink, parseEntraGuid, type EntraLinkCandidate, type EntraObjectIdLinkInput } from '@/lib/entra-object-link';

const TENANT = '11111111-2222-4333-8444-555555555555';
const OBJECT_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SUBJECT = 'pairwise-subject-for-this-application';

const imported = (overrides: Partial<EntraLinkCandidate> = {}): EntraLinkCandidate => ({ id: 'imported-user', isActive: true, entraObjectId: OBJECT_ID, accounts: [], ...overrides });
const decide = (overrides: Partial<EntraObjectIdLinkInput> = {}) => decideEntraObjectIdLink({
    provider: 'microsoft-entra-id',
    role: 'active',
    claims: { oid: OBJECT_ID, tid: TENANT, email: 'imported@example.test' },
    tenantId: TENANT,
    providerAccountId: SUBJECT,
    candidates: [imported()],
    ...overrides,
});

describe('parseEntraGuid', () => {
    it('accepts a GUID in any case and returns it in lowercase', () => {
        expect(parseEntraGuid(OBJECT_ID.toUpperCase())).toBe(OBJECT_ID);
    });

    it.each([undefined, null, '', 42, {}, 'not-a-guid', `${OBJECT_ID} `, `{${OBJECT_ID}}`, OBJECT_ID.replace(/-/g, ''), `${OBJECT_ID}\n`, OBJECT_ID.replace('a', '%')])('rejects %p', (value) => {
        expect(parseEntraGuid(value)).toBeNull();
    });
});

describe('linking a first Microsoft sign-in by Entra object ID', () => {
    it('links the only active user who carries the object ID', () => {
        expect(decide()).toEqual({ action: 'link', userId: 'imported-user' });
    });

    it('compares the object ID and the tenant as GUIDs, ignoring case', () => {
        expect(decide({ claims: { oid: OBJECT_ID.toUpperCase(), tid: TENANT.toUpperCase() } })).toEqual({ action: 'link', userId: 'imported-user' });
        expect(decide({ candidates: [imported({ entraObjectId: OBJECT_ID.toUpperCase() })], tenantId: ` ${TENANT.toUpperCase()} ` })).toEqual({ action: 'link', userId: 'imported-user' });
    });

    it('links even when the e-mail claim is not the stored address, and never by e-mail alone', () => {
        expect(decide({ claims: { oid: OBJECT_ID, tid: TENANT, email: 'renamed@example.test', preferred_username: 'renamed@example.test' } })).toEqual({ action: 'link', userId: 'imported-user' });
        expect(decide({ claims: { tid: TENANT, email: 'imported@example.test' } })).toEqual({ action: 'none' });
    });

    it('does nothing when no user carries the object ID', () => {
        expect(decide({ candidates: [] })).toEqual({ action: 'none' });
        expect(decide({ candidates: [imported({ entraObjectId: null })] })).toEqual({ action: 'none' });
        expect(decide({ candidates: [imported({ entraObjectId: 'ffffffff-bbbb-4ccc-8ddd-eeeeeeeeeeee' })] })).toEqual({ action: 'none' });
    });

    it('refuses a deactivated user with the usual reason', () => {
        expect(decide({ candidates: [imported({ isActive: false })] })).toEqual({ action: 'refuse', reason: 'account_deactivated', userId: 'imported-user' });
    });

    it.each(['not-a-guid', OBJECT_ID.replace(/-/g, ''), `${OBJECT_ID}%`, 42, null])('does nothing for the malformed object ID %p', (oid) => {
        expect(decide({ claims: { oid, tid: TENANT }, candidates: [imported({ entraObjectId: typeof oid === 'string' ? oid : null })] })).toEqual({ action: 'none' });
    });

    it('does nothing without an object ID claim', () => {
        expect(decide({ claims: { tid: TENANT } })).toEqual({ action: 'none' });
        expect(decide({ claims: undefined })).toEqual({ action: 'none' });
        expect(decide({ claims: null })).toEqual({ action: 'none' });
    });

    it('refuses a token from another tenant', () => {
        expect(decide({ claims: { oid: OBJECT_ID, tid: '99999999-2222-4333-8444-555555555555' } })).toEqual({ action: 'refuse', reason: 'entra_tenant_unverified', userId: 'imported-user' });
    });

    it('refuses when the tenant cannot be verified', () => {
        expect(decide({ claims: { oid: OBJECT_ID } })).toMatchObject({ action: 'refuse', reason: 'entra_tenant_unverified' });
        for (const tenantId of ['common', 'organizations', 'contoso.onmicrosoft.com', '', undefined]) {
            expect(decide({ tenantId })).toMatchObject({ action: 'refuse', reason: 'entra_tenant_unverified' });
        }
    });

    it.each(['oidc', 'oidc-next', 'credentials', 'azure-ad'])('does nothing for the provider %s', (provider) => {
        expect(decide({ provider })).toEqual({ action: 'none' });
    });

    it('refuses to add a second Microsoft identity to a user', () => {
        expect(decide({ candidates: [imported({ accounts: [{ providerAccountId: 'subject-from-a-previous-application' }] })] }))
            .toEqual({ action: 'refuse', reason: 'entra_identity_already_linked', userId: 'imported-user' });
    });

    it('refuses when several users carry the object ID', () => {
        expect(decide({ candidates: [imported(), imported({ id: 'duplicate', entraObjectId: OBJECT_ID.toUpperCase() })] })).toEqual({ action: 'refuse', reason: 'entra_object_id_ambiguous' });
    });

    it('leaves a signed-in owner to the session-based linking and refuses any other signed-in user', () => {
        expect(decide({ sessionUserId: 'imported-user' })).toEqual({ action: 'none' });
        expect(decide({ sessionUserId: 'imported-user', candidates: [imported({ accounts: [{ providerAccountId: 'subject-from-a-previous-application' }] })] })).toEqual({ action: 'none' });
        expect(decide({ sessionUserId: 'someone-else' })).toEqual({ action: 'refuse', reason: 'entra_object_id_owned_by_another_user', userId: 'imported-user' });
    });

    it('never links for a migration target', () => {
        expect(decide({ role: 'migration' })).toEqual({ action: 'none' });
    });

    it('never links a deactivated user, whatever else holds', () => {
        for (const overrides of [{ sessionUserId: 'someone-else' }, { role: 'migration' as const }, { tenantId: 'common' }]) {
            expect(decide({ ...overrides, candidates: [imported({ isActive: false })] })).toMatchObject({ action: 'refuse', reason: 'account_deactivated' });
        }
    });
});
