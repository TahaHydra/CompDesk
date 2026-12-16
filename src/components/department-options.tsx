'use client';

import { useLanguage } from '@/components/providers/language-provider';
import { ChoiceSelect, type Choice } from '@/components/ui/choice-select';
import { groupByOrganization, type OrganizedDepartment } from '@/lib/department-groups';

/** Chooses a department. Departments stand under their organization when some have one. */
export function DepartmentSelect({ departments, before = [], onChange, ...props }: Omit<Parameters<typeof ChoiceSelect>[0], 'options'> & {
    departments: readonly OrganizedDepartment[];
    /** Choices above the departments, such as all of them. */
    before?: readonly Choice[];
}) {
    const { t } = useLanguage();
    const groups = groupByOrganization(departments);
    const named = groups.some((group) => group.name);
    const options = groups.flatMap((group) => group.departments.map((department) => ({
        value: department.id, label: department.name, group: named ? group.name ?? t('Other departments') : undefined,
    })));
    return <ChoiceSelect {...props} onChange={onChange} options={[...before, ...options]} />;
}
