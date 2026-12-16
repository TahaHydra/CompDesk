import { NextRequest, NextResponse } from 'next/server';
import { Prisma, Role } from '@prisma/client';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { auth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { assertApiResponseSafe } from '@/lib/api-dto';
import { auditLog } from '@/lib/audit';
import logger from '@/lib/logger';
import { normalizeEmail } from '@/lib/email-identity';
import { clearLoginFailures } from '@/lib/login-throttle';
import { createUserSchema, deactivateUserSchema, updateUserSchema } from '@/lib/user-validation';
import { requestSourceIp } from '@/lib/request-ip';
import { colleaguesWhere, isAgentRole, loadStaffScope, navigableQueueIds, type StaffScope } from '@/lib/permissions';
import { redactPerson } from '@/lib/people-privacy';
import { loadPrivacyContext, staffDepartmentsByUser } from '@/lib/people-privacy-server';
import { parsePage } from '@/lib/list-pagination';
import { dropUnusableGrants } from '@/lib/staff-access';
import { parseUserStatus, userDepartmentSchema, userListWhere } from '@/lib/user-list-filter';

function generatePassword(length = 20): string {
    const charset = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%&*';
    const bytes = crypto.randomBytes(length);
    return Array.from(bytes, (byte) => charset[byte % charset.length]).join('');
}



async function lockSuperAdminInvariant(tx: Prisma.TransactionClient) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(1937824631)`;
}

type MembershipRole = 'agent' | 'requester';

/** Existing memberships in inactive departments may stay; new ones must target active departments. */
async function assertNewMemberships(tx: Prisma.TransactionClient, userId: string, role: MembershipRole, queueIds: string[]) {
    const existing = await tx.queueMember.findMany({ where: { userId, role }, select: { queueId: true } });
    const existingIds = new Set(existing.map((member) => member.queueId));
    const addedIds = queueIds.filter((id) => !existingIds.has(id));
    const active = addedIds.length ? await tx.queue.count({ where: { id: { in: addedIds }, isActive: true } }) : 0;
    if (active !== addedIds.length) throw new Error('INVALID_QUEUE');
}

async function replaceMemberships(tx: Prisma.TransactionClient, userId: string, role: MembershipRole, queueIds: string[]) {
    await tx.queueMember.deleteMany({ where: { userId, role } });
    if (queueIds.length > 0) await tx.queueMember.createMany({ data: queueIds.map((queueId) => ({ userId, queueId, role })) });
}

function prismaConflict(error: unknown) {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

// GET /api/users — scoped staff directory and Super Admin management list.
export async function GET(request: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        if (!isAgentRole(session.user.role)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

        const userSelect = {
            id: true,
            name: true,
            email: true,
            jobTitle: true,
            role: true,
            isActive: true,
            createdAt: true,
            entraObjectId: true,
            passwordHash: true,
            queueMemberships: { select: { queueId: true, role: true } },
            categoryMemberships: { select: { category: { select: { id: true, name: true, queueId: true } } } },
            organizationMemberships: { select: { organization: { select: { id: true, name: true } } } },
        } as const;
        let users;
        let total: number | undefined;
        let viewerScope: StaffScope | null = null;
        const params = request.nextUrl.searchParams;
        // Keep the existing directory contract for assignment pickers. Only the
        // management page can search by email or obtain a count of all accounts.
        if (['page', 'limit', 'q', 'status', 'department'].some((key) => params.has(key))) {
            if (session.user.role !== 'SUPER_ADMIN') return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
            const paging = parsePage(params);
            const status = parseUserStatus(params.get('status'));
            const department = userDepartmentSchema.safeParse(params.get('department') ?? 'all');
            if (!paging || !status || !department.success || [...params.keys()].some((key) => params.getAll(key).length !== 1)) {
                return NextResponse.json({ error: 'Invalid pagination' }, { status: 400 });
            }
            const { page, limit, q } = paging;
            const where = userListWhere(q, status, department.data);
            [users, total] = await prisma.$transaction(async (tx) => Promise.all([
                tx.user.findMany({ where, select: userSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * limit, take: limit }),
                tx.user.count({ where }),
            ]), { isolationLevel: 'RepeatableRead' });
        } else if (session.user.role === 'SUPER_ADMIN') {
            users = await prisma.user.findMany({ select: userSelect, orderBy: { name: 'asc' } });
        } else {
            viewerScope = await loadStaffScope(session.user.id, session.user.role);
            users = await prisma.user.findMany({
                where: { OR: [
                    { id: session.user.id },
                    { AND: [colleaguesWhere(viewerScope), { NOT: { role: 'SUPER_ADMIN', isActive: false } }] },
                ] },
                select: userSelect,
                orderBy: { name: 'asc' },
            });
        }
        // Super Admins manage accounts and see everything. For other staff this is a scoped
        // directory, so contact details follow the people privacy policy, evaluated through
        // the departments each person works in.
        const privacy = session.user.role === 'SUPER_ADMIN' ? null : await loadPrivacyContext(session.user);
        const departments = privacy ? await staffDepartmentsByUser(users.map((user) => user.id)) : null;
        const directory = users.map(({ passwordHash, ...user }) => {
            const listed = {
                ...user,
                loginMethod: user.entraObjectId ? 'SSO' : 'Local',
                hasPassword: Boolean(passwordHash),
            };
            if (!privacy) return listed;
            // How access is granted concerns Super Admins only.
            const visible: Omit<typeof listed, 'categoryMemberships' | 'organizationMemberships'> & Partial<typeof listed> = { ...listed };
            delete visible.categoryMemberships;
            delete visible.organizationMemberships;
            // Only memberships in departments the viewer can reach, never the rest of a colleague's grants.
            const reachable = viewerScope ? navigableQueueIds(viewerScope) : [];
            visible.queueMemberships = user.queueMemberships.filter((membership) => user.id === session.user.id || reachable.includes(membership.queueId));
            const context = (departments?.get(user.id) ?? []).map((department) => department.id);
            return redactPerson(visible, privacy.policy, privacy.viewer, context);
        });
        return NextResponse.json(assertApiResponseSafe(total === undefined ? directory : { users: directory, total }),
            { headers: { 'Cache-Control': 'private, no-store' } });
    } catch (error) {
        logger.error('Failed to fetch users', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// POST /api/users — create a local account.
export async function POST(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Only super administrators can manage users' }, { status: 403 });
        }
        const parsed = createUserSchema.safeParse(await req.json());
        if (!parsed.success) return NextResponse.json({ error: 'User validation failed', details: parsed.error.flatten() }, { status: 400 });
        const email = normalizeEmail(parsed.data.email);
        if (await prisma.user.findUnique({ where: { normalizedEmail: email }, select: { id: true } })) {
            return NextResponse.json({ error: 'A user with this email already exists' }, { status: 409 });
        }

        const generatedPassword = parsed.data.password ? undefined : generatePassword();
        const passwordHash = await bcrypt.hash(parsed.data.password ?? generatedPassword!, 12);
        const user = await prisma.user.create({
            data: {
                name: parsed.data.name,
                email,
                normalizedEmail: email,
                passwordHash,
                role: parsed.data.role,
                isActive: true,
            },
            select: { id: true, name: true, email: true, role: true, isActive: true },
        });
        void auditLog({
            userId: session.user.id,
            action: 'user.created',
            entity: 'user',
            entityId: user.id,
            metadata: { targetEmail: user.email, targetRole: user.role, generatedPassword: Boolean(generatedPassword) },
            ipAddress: requestSourceIp(req),
            userAgent: req.headers.get('user-agent') || undefined,
        });
        return NextResponse.json({ ...user, ...(generatedPassword ? { generatedPassword } : {}) }, { status: 201 });
    } catch (error) {
        if (prismaConflict(error)) return NextResponse.json({ error: 'A user with this email already exists' }, { status: 409 });
        logger.error('Failed to create user', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// PATCH /api/users — atomically update account security and memberships.
export async function PATCH(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Only super administrators can manage users' }, { status: 403 });
        }
        const parsed = updateUserSchema.safeParse(await req.json());
        if (!parsed.success) return NextResponse.json({ error: 'User validation failed', details: parsed.error.flatten() }, { status: 400 });
        const { userId, role, name, email: rawEmail, isActive, jobTitle, queueIds, requestQueueIds, resetPassword, password } = parsed.data;
        const normalizedEmail = rawEmail === undefined ? undefined : normalizeEmail(rawEmail);
        const generatedPassword = resetPassword ? generatePassword() : undefined;
        const nextPassword = password ?? generatedPassword;
        const passwordHash = nextPassword ? await bcrypt.hash(nextPassword, 12) : undefined;
        const securityChangedAt = new Date();

        const user = await prisma.$transaction(async (tx) => {
            await lockSuperAdminInvariant(tx);
            const target = await tx.user.findUnique({
                where: { id: userId },
                select: { id: true, role: true, isActive: true, normalizedEmail: true },
            });
            if (!target) throw new Error('USER_NOT_FOUND');
            if (userId === session.user.id && ((role && role !== target.role) || isActive === false)) {
                throw new Error('SELF_SECURITY_CHANGE');
            }
            if (target.role === 'SUPER_ADMIN' && ((role && role !== 'SUPER_ADMIN') || isActive === false)) {
                const activeSuperAdmins = await tx.user.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
                if (activeSuperAdmins <= 1) throw new Error('LAST_SUPER_ADMIN');
            }
            if (normalizedEmail && normalizedEmail !== target.normalizedEmail) {
                const duplicate = await tx.user.findUnique({ where: { normalizedEmail }, select: { id: true } });
                if (duplicate && duplicate.id !== userId) throw new Error('DUPLICATE_EMAIL');
            }
            const nextRole = role ?? target.role;
            if (requestQueueIds?.length && nextRole !== Role.USER) throw new Error('REQUESTERS_ONLY');
            if (queueIds?.length && nextRole === Role.USER) throw new Error('STAFF_ONLY');
            if (queueIds) await assertNewMemberships(tx, userId, 'agent', queueIds);
            // Kept for older clients. The access editor is the main path; this one must not create
            // a whole-department grant beside selected categories of the same department.
            if (queueIds?.length && await tx.categoryMember.count({ where: { userId, category: { queueId: { in: queueIds } } } })) {
                throw new Error('DEPARTMENT_AND_CATEGORIES');
            }
            if (requestQueueIds) await assertNewMemberships(tx, userId, 'requester', requestQueueIds);

            const revokesSessions = Boolean(
                passwordHash
                || normalizedEmail && normalizedEmail !== target.normalizedEmail
                || role && role !== target.role
                || isActive !== undefined && isActive !== target.isActive
            );
            const updateData: Prisma.UserUpdateInput = {
                ...(role ? { role } : {}),
                ...(name !== undefined ? { name } : {}),
                ...(jobTitle !== undefined ? { jobTitle } : {}),
                ...(normalizedEmail !== undefined ? { email: normalizedEmail, normalizedEmail } : {}),
                ...(isActive !== undefined ? { isActive } : {}),
                ...(passwordHash ? { passwordHash } : {}),
                ...(revokesSessions ? { sessionVersion: { increment: 1 }, credentialsChangedAt: securityChangedAt } : {}),
            };
            const updated = await tx.user.update({
                where: { id: userId },
                data: updateData,
                select: { id: true, name: true, email: true, role: true, isActive: true, normalizedEmail: true, sessionVersion: true },
            });
            if (queueIds) await replaceMemberships(tx, userId, 'agent', queueIds);
            if (requestQueueIds) await replaceMemberships(tx, userId, 'requester', requestQueueIds);
            if (role) await dropUnusableGrants(tx, userId, role);
            return updated;
        });

        if (passwordHash) await clearLoginFailures(user.normalizedEmail, 'unknown');
        void auditLog({
            userId: session.user.id,
            action: resetPassword || password ? 'user.password_reset' : 'user.updated',
            entity: 'user',
            entityId: userId,
            metadata: {
                changes: [
                    role !== undefined && 'role',
                    name !== undefined && 'name',
                    normalizedEmail !== undefined && 'email',
                    isActive !== undefined && 'isActive',
                    queueIds !== undefined && 'queueIds',
                    requestQueueIds !== undefined && 'requestQueueIds',
                    passwordHash && 'passwordHash',
                ].filter(Boolean),
                ...(queueIds ? { queueIds } : {}),
                ...(requestQueueIds ? { requestQueueIds } : {}),
                sessionsRevoked: Boolean(passwordHash || normalizedEmail !== undefined || role !== undefined || isActive !== undefined),
            },
            ipAddress: requestSourceIp(req),
            userAgent: req.headers.get('user-agent') || undefined,
        });
        return NextResponse.json({
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            isActive: user.isActive,
            ...(generatedPassword ? { generatedPassword } : {}),
        }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        if (error instanceof Error) {
            const expected: Record<string, [string, number]> = {
                USER_NOT_FOUND: ['User not found', 404],
                SELF_SECURITY_CHANGE: ['You cannot demote or deactivate your own account', 400],
                LAST_SUPER_ADMIN: ['At least one active super administrator is required', 409],
                DUPLICATE_EMAIL: ['A user with this email already exists', 409],
                REQUESTERS_ONLY: ['Request access applies to requesters only; staff use their department assignments', 400],
                STAFF_ONLY: ['Department assignments apply to staff only; requesters use request access', 400],
                INVALID_QUEUE: ['One or more departments do not exist or are inactive', 400],
                DEPARTMENT_AND_CATEGORIES: ['Choose either a whole department or some of its categories', 400],
            };
            if (expected[error.message]) return NextResponse.json({ error: expected[error.message][0] }, { status: expected[error.message][1] });
        }
        if (prismaConflict(error)) return NextResponse.json({ error: 'A user with this email already exists' }, { status: 409 });
        logger.error('Failed to update user', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}

// DELETE /api/users?id=... — routine removal is always deactivation.
export async function DELETE(req: NextRequest) {
    try {
        const session = await auth();
        if (!session?.user || session.user.role !== 'SUPER_ADMIN') {
            return NextResponse.json({ error: 'Only super administrators can manage users' }, { status: 403 });
        }
        const parsed = deactivateUserSchema.safeParse({ id: req.nextUrl.searchParams.get('id') });
        if (!parsed.success) return NextResponse.json({ error: 'A valid user ID is required', details: parsed.error.flatten() }, { status: 400 });
        if (parsed.data.id === session.user.id) return NextResponse.json({ error: 'You cannot deactivate your own account' }, { status: 400 });

        const result = await prisma.$transaction(async (tx) => {
            await lockSuperAdminInvariant(tx);
            const target = await tx.user.findUnique({ where: { id: parsed.data.id }, select: { id: true, role: true, isActive: true, normalizedEmail: true } });
            if (!target) throw new Error('USER_NOT_FOUND');
            if (!target.isActive) return { target, changed: false };
            if (target.role === 'SUPER_ADMIN') {
                const activeSuperAdmins = await tx.user.count({ where: { role: 'SUPER_ADMIN', isActive: true } });
                if (activeSuperAdmins <= 1) throw new Error('LAST_SUPER_ADMIN');
            }
            await tx.user.update({
                where: { id: target.id },
                data: { isActive: false, sessionVersion: { increment: 1 }, credentialsChangedAt: new Date() },
            });
            return { target, changed: true };
        });
        void auditLog({
            userId: session.user.id,
            action: 'user.deactivated',
            entity: 'user',
            entityId: parsed.data.id,
            metadata: { alreadyInactive: !result.changed, routineHardDeleteDisabled: true },
            ipAddress: requestSourceIp(req),
            userAgent: req.headers.get('user-agent') || undefined,
        });
        return NextResponse.json({
            success: true,
            deactivated: true,
            message: result.changed ? 'User deactivated. Existing sessions have been revoked.' : 'User was already deactivated.',
        });
    } catch (error) {
        if (error instanceof Error && error.message === 'USER_NOT_FOUND') return NextResponse.json({ error: 'User not found' }, { status: 404 });
        if (error instanceof Error && error.message === 'LAST_SUPER_ADMIN') return NextResponse.json({ error: 'At least one active super administrator is required' }, { status: 409 });
        logger.error('Failed to deactivate user', { error });
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
