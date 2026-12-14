export interface OrganizedDepartment { id: string; name: string; organization?: { id: string; name: string } | null }

/**
 * Departments under their organization, in name order, with ungrouped departments last.
 * Without organizations this is one group without a name, so nothing extra is shown.
 */
export function groupByOrganization<T extends OrganizedDepartment>(departments: readonly T[]): Array<{ id: string; name: string | null; departments: T[] }> {
    const groups = new Map<string, { id: string; name: string | null; departments: T[] }>();
    for (const department of departments) {
        const { id, name } = department.organization ?? { id: 'none', name: null };
        if (!groups.has(id)) groups.set(id, { id, name, departments: [] });
        groups.get(id)!.departments.push(department);
    }
    return [...groups.values()].sort((left, right) => left.name === null ? 1 : right.name === null ? -1 : left.name.localeCompare(right.name));
}
