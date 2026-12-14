'use client';

import { useLanguage } from '@/components/providers/language-provider';
import { SelectGroup, SelectItem, SelectLabel } from '@/components/ui/select';
import { groupByOrganization, type OrganizedDepartment } from '@/lib/department-groups';

/** The options of a department select. */
export function DepartmentOptions({ departments }: { departments: readonly OrganizedDepartment[] }) {
    const { t } = useLanguage();
    const groups = groupByOrganization(departments);
    const named = groups.some((group) => group.name);
    return groups.map((group) => (
        <SelectGroup key={group.id}>
            {named ? <SelectLabel>{group.name ?? t('Other departments')}</SelectLabel> : null}
            {group.departments.map((department) => <SelectItem key={department.id} value={department.id}>{department.name}</SelectItem>)}
        </SelectGroup>
    ));
}
