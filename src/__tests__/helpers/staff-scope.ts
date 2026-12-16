import type { StaffScope } from '@/lib/permissions';

export const GLOBAL_SCOPE: StaffScope = { global: true, departmentIds: [], categories: [], administeredDepartmentIds: [] };
export const departmentScope = (...departmentIds: string[]): StaffScope => ({ ...GLOBAL_SCOPE, global: false, departmentIds });

/**
 * Answers the department lookups behind `loadStaffScope` from plain lists, and every other
 * `queue.findMany` with `departments`. Real grants are covered in category-access-postgres.test.ts.
 */
export function fakeDepartments({ agent = [], admin = [], departments = [] }: { agent?: string[]; admin?: string[]; departments?: Array<{ id: string; name: string }> }) {
    return async ({ where }: { where?: object } = {}) => {
        const grant = JSON.stringify(where ?? {});
        if (grant.includes('"role":"admin"')) return admin.map((id) => ({ id }));
        if (grant.includes('"role":"agent"')) return agent.map((id) => ({ id }));
        return departments;
    };
}
