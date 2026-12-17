import { normalizeSettingValue, SettingsValidationError } from '@/lib/settings-validation';

describe('settings validation', () => {
    it('normalizes valid SMTP settings', () => {
        expect(normalizeSettingValue('smtp_host', ' smtp.example.com ')).toBe('smtp.example.com');
        expect(normalizeSettingValue('smtp_port', '0465')).toBe('465');
        expect(normalizeSettingValue('smtp_from', 'CompDesk <support@example.com>')).toBe('CompDesk <support@example.com>');
        expect(normalizeSettingValue('smtp_secure', 'true')).toBe('true');
    });

    it.each([
        ['smtp_host', 'https://smtp.example.com'],
        ['smtp_port', '0'],
        ['smtp_port', 'not-a-port'],
        ['smtp_from', 'not-an-email'],
        ['smtp_secure', 'yes'],
        ['updates_automatic', 'yes'],
        ['email_on_ticket_created', '1'],
        ['azure_ad_client_secret', 'secret\nINJECTED=true'],
    ])('rejects an invalid %s value', (key, value) => {
        expect(() => normalizeSettingValue(key, value)).toThrow(SettingsValidationError);
    });

    it('normalizes ticket numbering values', () => {
        expect(normalizeSettingValue('ticket_key_style', 'sequential')).toBe('sequential');
        expect(['TCK', ' acme ', 'It-2', 'a1', 'GLPI-HEAD-OFFICE'].map((prefix) => normalizeSettingValue('ticket_key_prefix', prefix)))
            .toEqual(['TCK', 'ACME', 'IT-2', 'A1', 'GLPI-HEAD-OFFICE']);
        expect(normalizeSettingValue('ticket_key_next_number', ' 002525 ')).toBe('2525');
        expect(normalizeSettingValue('ticket_key_next_number', 2147483647)).toBe('2147483647');
    });

    it.each([
        ['ticket_key_style', 'monthly'],
        ...['', 'A', '1AB', '-AB', 'AB-', 'AB--C', 'AB_C', 'A B', 'AB.C', 'ÉTÉ', 'Aß', 'TCK-2026-000001/..', 'ABCDEFGHIJKLMNOPQ'].map((prefix) => ['ticket_key_prefix', prefix]),
        ...['', '0', '-5', '1.5', '1e3', 'abc', '2147483648', '99999999999999999999'].map((number) => ['ticket_key_next_number', number]),
    ])('rejects the ticket numbering value %s = %j', (key, value) => {
        expect(() => normalizeSettingValue(key, value)).toThrow(SettingsValidationError);
    });
});
