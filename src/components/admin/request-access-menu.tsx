'use client';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useLanguage } from '@/components/providers/language-provider';

interface Department { id: string; name: string; isActive?: boolean; isPublic?: boolean }

/** Private departments a requester may open tickets in. Public ones are listed too, so the menu shows everything the person can use. */
export function RequestAccessMenu({ name, departments, granted, disabled, staff, onChange }: {
    name: string;
    departments: Department[];
    granted: string[];
    disabled: boolean;
    staff?: boolean;
    onChange: (queueIds: string[]) => void;
}) {
    const { t } = useLanguage();
    const privateGrants = departments.filter((department) => granted.includes(department.id) && !department.isPublic).length;
    const summary = privateGrants
        ? t(privateGrants === 1 ? '{count} private department' : '{count} private departments', { count: privateGrants })
        : t('Public departments only');
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" aria-label={`${t('Request access')} · ${name} · ${summary}`}>{staff ? t('Request access') : summary}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-72" align="end">
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">{t(staff ? 'Extra request access for {name}' : 'Departments where {name} can open tickets', { name })}</DropdownMenuLabel>
                {departments.filter((department) => department.isActive !== false || granted.includes(department.id)).map((department) => (
                    <DropdownMenuCheckboxItem
                        key={department.id}
                        checked={Boolean(department.isPublic) || granted.includes(department.id)}
                        disabled={disabled || Boolean(department.isPublic)}
                        onCheckedChange={(checked) => onChange(checked ? [...granted, department.id] : granted.filter((id) => id !== department.id))}
                    >
                        <span className="min-w-0 flex-1 truncate">{department.name}</span>
                        {department.isPublic ? <span className="ml-2 shrink-0 text-xs">{t('Public, open to everyone')}</span> : null}
                        {department.isActive === false ? <Badge variant="inactive" className="ml-2">{t('Inactive')}</Badge> : null}
                    </DropdownMenuCheckboxItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
