'use client';

import type { ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/components/ui/use-toast';
import { useLanguage } from '@/components/providers/language-provider';
import { readPemFile } from '@/lib/settings-client';

/** A PEM value that can be pasted or loaded from a file. Nothing is kept in browser storage. */
export function PemField({ id, label, help, value, onChange, disabled = false, privateKey = false, configured = false, action }: {
    id: string;
    label: string;
    help?: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    privateKey?: boolean;
    /** A saved private key is never sent back, so its presence is written in the placeholder. */
    configured?: boolean;
    action?: ReactNode;
}) {
    const { t } = useLanguage();
    const { toast } = useToast();
    const placeholder = privateKey
        ? configured ? t('A private key is configured. Paste or load a new one to replace it.') : '-----BEGIN PRIVATE KEY-----'
        : '-----BEGIN CERTIFICATE-----';
    return (
        <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Label htmlFor={id}>{label}</Label>
                <div className="flex items-center gap-1">
                    {action}
                    <label className={`inline-flex h-8 items-center rounded-md border px-2 text-xs font-medium focus-within:ring-2 focus-within:ring-ring ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
                        <Upload className="mr-1 h-3.5 w-3.5" aria-hidden="true" />{t('Load file')}<span className="sr-only">: {label}</span>
                        <input type="file" accept=".pem,.crt,.cer,.key" className="sr-only" disabled={disabled} onChange={async (event) => {
                            try { const text = await readPemFile(event.target.files?.[0]); if (text !== null) onChange(text); }
                            catch (error) { toast({ title: t('File not loaded'), description: error instanceof Error ? t(error.message) : t('Unknown error'), variant: 'destructive' }); }
                            event.target.value = '';
                        }} />
                    </label>
                </div>
            </div>
            <Textarea id={id} rows={4} spellCheck={false} autoComplete="off" className="font-mono text-xs" disabled={disabled} placeholder={placeholder}
                aria-describedby={help ? `${id}-help` : undefined} value={value} onChange={(event) => onChange(event.target.value)} />
            {help ? <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p> : null}
        </div>
    );
}
