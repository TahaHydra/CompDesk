import fs from 'fs';
import path from 'path';
import { ROLE_PERMISSION_MATRIX } from '@/lib/role-permission-matrix';

function source(relativePath: string) { return fs.readFileSync(path.join(process.cwd(), ...relativePath.split('/')), 'utf8'); }

describe('central role permission matrix', () => {
    it('documents department ADMIN as scoped and SUPER_ADMIN as global', () => {
        expect(ROLE_PERMISSION_MATRIX.ADMIN.ticketScope).toBe('administered_or_assigned_departments_or_categories');
        expect(ROLE_PERMISSION_MATRIX.ADMIN.globalSettings).toBe(false);
        expect(ROLE_PERMISSION_MATRIX.ADMIN.permanentTicketDeletion).toBe(false);
        expect(ROLE_PERMISSION_MATRIX.SUPER_ADMIN.ticketScope).toBe('global');
        expect(ROLE_PERMISSION_MATRIX.SUPER_ADMIN.globalSettings).toBe(true);
        expect(ROLE_PERMISSION_MATRIX.SUPER_ADMIN.permanentTicketDeletion).toBe(true);
        expect(source('docs/PERMISSIONS.md')).toContain('“ADMIN” never means global access');
    });

    it('keeps global access and administrator grants tied to their roles', () => {
        // Behaviour is covered against PostgreSQL in category-access-postgres.test.ts.
        const permissions = source('src/lib/permissions.ts');
        expect(permissions.match(/global: true/g)).toHaveLength(1);
        expect(permissions).toContain("if (role === 'SUPER_ADMIN') return { ...NO_ACCESS, global: true }");
        expect(permissions).toContain("role === 'ADMIN' ? queueIds(administeredQueueWhere(userId), db) : Promise.resolve([])");
        expect(permissions).toContain("if (role === 'USER') return ticket.requesterId === userId");
    });
});