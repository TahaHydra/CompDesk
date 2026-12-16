import { groupByOrganization } from '@/lib/department-groups';

it('lists departments under their organization, then the ungrouped ones', () => {
    const north = { id: 'n', name: 'North' }, east = { id: 'e', name: 'East' };
    const departments = [{ id: '1', name: 'Finance', organization: north }, { id: '2', name: 'Front desk' }, { id: '3', name: 'IT', organization: east }, { id: '4', name: 'Law', organization: north }];
    expect(groupByOrganization(departments).map((group) => [group.name, group.departments.map(({ name }) => name)])).toEqual([['East', ['IT']], ['North', ['Finance', 'Law']], [null, ['Front desk']]]);
});

it('stays one unnamed group without organizations', () => {
    expect(groupByOrganization([{ id: '1', name: 'IT', organization: null }, { id: '2', name: 'HR' }])).toEqual([expect.objectContaining({ name: null, departments: expect.any(Array) })]);
    expect(groupByOrganization([])).toEqual([]);
});
