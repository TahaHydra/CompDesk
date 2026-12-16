import { z } from 'zod';

export const PRIORITIES = ['LOW', 'NORMAL', 'HIGH', 'URGENT'] as const;
export const SEVERITIES = ['S1', 'S2', 'S3', 'S4'] as const;
export type PriorityLevel = (typeof PRIORITIES)[number];
export type SeverityLevel = (typeof SEVERITIES)[number];

/** Preset colors. Each one is a .tone-* class in globals.css with checked light and dark contrast. */
export const LEVEL_TONES = ['slate', 'blue', 'cyan', 'green', 'amber', 'orange', 'red', 'pink', 'violet'] as const;
export type LevelTone = (typeof LEVEL_TONES)[number];

export const TONE_LABELS: Record<LevelTone, string> = {
    slate: 'Slate', blue: 'Blue', cyan: 'Cyan', green: 'Green', amber: 'Amber',
    orange: 'Orange', red: 'Red', pink: 'Pink', violet: 'Violet',
};

export const PRIORITY_DESCRIPTIONS: Record<PriorityLevel, string> = {
    LOW: 'Can wait until other work is done.',
    NORMAL: 'Handled in the usual order.',
    HIGH: 'Handled before normal requests.',
    URGENT: 'Needs attention right away.',
};

export const SEVERITY_DESCRIPTIONS: Record<SeverityLevel, string> = {
    S1: 'A service is down or many people cannot work.',
    S2: 'An important function is badly degraded.',
    S3: 'Some people are affected, or there is a workaround.',
    S4: 'Minor issue with little effect on work.',
};

const toneSchema = z.enum(LEVEL_TONES);

export const levelColorsSchema = z.object({
    priority: z.object({ LOW: toneSchema, NORMAL: toneSchema, HIGH: toneSchema, URGENT: toneSchema }).strict(),
    severity: z.object({ S1: toneSchema, S2: toneSchema, S3: toneSchema, S4: toneSchema }).strict(),
}).strict();

export type LevelColors = z.infer<typeof levelColorsSchema>;

export const DEFAULT_LEVEL_COLORS: LevelColors = {
    priority: { LOW: 'slate', NORMAL: 'blue', HIGH: 'amber', URGENT: 'red' },
    severity: { S1: 'red', S2: 'orange', S3: 'amber', S4: 'slate' },
};

export const LEVEL_COLORS_SETTING = 'ticket_level_colors';

/** Reads the stored setting; anything missing or invalid falls back to the defaults. */
export function parseLevelColors(value: string | null | undefined): LevelColors {
    if (!value) return DEFAULT_LEVEL_COLORS;
    try {
        const parsed = levelColorsSchema.safeParse(JSON.parse(value));
        return parsed.success ? parsed.data : DEFAULT_LEVEL_COLORS;
    } catch {
        return DEFAULT_LEVEL_COLORS;
    }
}

export function isPriority(value: unknown): value is PriorityLevel {
    return typeof value === 'string' && (PRIORITIES as readonly string[]).includes(value);
}

export function isSeverity(value: unknown): value is SeverityLevel {
    return typeof value === 'string' && (SEVERITIES as readonly string[]).includes(value);
}
