export interface AuditItem { file: string; line: number; text: string; generated?: boolean }
export function isInterfaceText(value: string): boolean;
export function auditSource(file: string, text: string, options?: { isServer?: boolean }): { keys: AuditItem[]; unwrapped: AuditItem[] };
export function auditProject(root: string, french: Readonly<Record<string, string>>): { missing: AuditItem[]; unwrapped: AuditItem[] };
export function readFrenchDictionary(root: string): { entries: Record<string, string>; duplicates: string[] };
export function placeholderMismatches(entries: Readonly<Record<string, string>>): string[];
