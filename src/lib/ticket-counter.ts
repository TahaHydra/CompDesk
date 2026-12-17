import type { Prisma } from '@prisma/client';
import { normalizeSettingValue, SettingsValidationError } from '@/lib/settings-validation';
import {
    DEFAULT_TICKET_NUMBERING, formatTicketKey, MAX_TICKET_NUMBER, TICKET_KEY_PREFIX_PATTERN,
    type TicketKeyStyle, type TicketNumbering,
} from '@/lib/ticket-numbering';

type Client = Pick<Prisma.TransactionClient, '$queryRaw' | 'appSetting' | 'ticket' | 'ticketCounter'>;
export type TicketNumberingChange = { style?: TicketKeyStyle; prefix?: string; nextNumber?: number };

// The sequential style keeps its count under year 0. No calendar year matches it, so it never restarts.
const SEQUENTIAL_YEAR = 0;
// Occupied numbers tried one by one before a single search for the highest existing key replaces them.
const SKIP_LIMIT = 100;

const counterYear = (numbering: TicketNumbering, year: number) => numbering.style === 'sequential' ? SEQUENTIAL_YEAR : year;

// Serializes reservations with each other and with numbering changes. Covers the first ticket and the yearly restart too.
const lockTicketNumbering = (tx: Prisma.TransactionClient) => tx.$executeRaw`SELECT pg_advisory_xact_lock(1449756211)`;

function saveCounter(tx: Prisma.TransactionClient, numbering: TicketNumbering, year: number, count: number) {
    const data = { year: counterYear(numbering, year), count };
    return tx.ticketCounter.upsert({ where: { id: 'singleton' }, update: data, create: { id: 'singleton', ...data } });
}

/** The saved numbering. A missing or unusable value falls back to its default. */
async function readTicketNumbering(db: Client): Promise<TicketNumbering> {
    const rows = await db.appSetting.findMany({ where: { key: { in: ['ticket_key_style', 'ticket_key_prefix'] } } });
    const saved = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    return {
        style: saved.ticket_key_style === 'sequential' ? 'sequential' : DEFAULT_TICKET_NUMBERING.style,
        prefix: TICKET_KEY_PREFIX_PATTERN.test(saved.ticket_key_prefix ?? '') ? saved.ticket_key_prefix : DEFAULT_TICKET_NUMBERING.prefix,
    };
}

/** The highest number among existing keys of this numbering, for the yearly style within `year`. 0 when there is none. */
async function highestTicketNumber(db: Client, numbering: TicketNumbering, year: number): Promise<number> {
    const stem = numbering.style === 'sequential' ? numbering.prefix : `${numbering.prefix}-${year}`;
    const rows = await db.$queryRaw<{ highest: string | null }[]>`
        SELECT max(substring(key from '[0-9]+$')::numeric)::text AS highest FROM tickets WHERE key ~ ${`^${stem}-[0-9]+$`}`;
    return Number(rows[0]?.highest ?? 0);
}

/** The first number after `last` whose key is free. Each try is one lookup in the unique index on the key. */
async function nextFreeNumber(db: Client, numbering: TicketNumbering, year: number, last: number): Promise<number> {
    for (let count = last + 1; count <= last + SKIP_LIMIT; count++) {
        if (!await db.ticket.findUnique({ where: { key: formatTicketKey(numbering, year, count) }, select: { id: true } })) return count;
    }
    // A long run of taken numbers, such as a later import. Its end is above every existing key.
    return await highestTicketNumber(db, numbering, year) + 1;
}

export async function reserveNextTicketKey(tx: Prisma.TransactionClient, year: number): Promise<string> {
    await lockTicketNumbering(tx);
    const numbering = await readTicketNumbering(tx);
    const counter = await tx.ticketCounter.findUnique({ where: { id: 'singleton' } });
    // A missing counter, or one left by another year or style, says nothing about this series. Its existing keys do.
    const last = counter?.year === counterYear(numbering, year) ? counter.count : await highestTicketNumber(tx, numbering, year);
    const count = await nextFreeNumber(tx, numbering, year, last);
    if (count > MAX_TICKET_NUMBER) throw new Error('Ticket numbering has reached its largest number. Choose another ticket prefix in Settings.');
    await saveCounter(tx, numbering, year, count);
    return formatTicketKey(numbering, year, count);
}

/** The numbering fields of a settings request, validated. A field that is not submitted keeps its saved value. */
export function parseTicketNumberingChange(submitted: (key: string) => unknown): TicketNumberingChange {
    const read = (key: string) => {
        const value = submitted(key);
        return value === undefined ? undefined : normalizeSettingValue(key, value);
    };
    const nextNumber = read('ticket_key_next_number');
    return {
        style: read('ticket_key_style') as TicketKeyStyle | undefined, prefix: read('ticket_key_prefix'),
        nextNumber: nextNumber === undefined ? undefined : Number(nextNumber),
    };
}

/** What saving `change` would give: the numbering, its next ticket and the lowest next number that may be chosen. */
export async function previewTicketNumbering(db: Client, change: TicketNumberingChange = {}, year = new Date().getFullYear()) {
    const saved = await readTicketNumbering(db);
    const numbering: TicketNumbering = { style: change.style ?? saved.style, prefix: change.prefix ?? saved.prefix };
    const highest = await highestTicketNumber(db, numbering, year);
    const minimum = highest + 1;
    if (change.nextNumber !== undefined) {
        if (numbering.style !== 'sequential') throw new SettingsValidationError('The next ticket number can only be set for sequential numbering.');
        if (change.nextNumber < minimum) {
            throw new SettingsValidationError(`The next ticket number must be at least ${minimum} because ${formatTicketKey(numbering, year, highest)} already exists.`);
        }
    }
    // The counter can be ahead of the existing keys. It only counts while the numbering stays the same.
    const counter = await db.ticketCounter.findUnique({ where: { id: 'singleton' } });
    const reached = numbering.style === saved.style && numbering.prefix === saved.prefix && counter?.year === counterYear(numbering, year) ? counter.count : 0;
    const next = change.nextNumber ?? Math.max(highest, reached) + 1;
    if (next > MAX_TICKET_NUMBER) throw new SettingsValidationError(`Ticket keys starting with ${numbering.prefix}- have reached the largest ticket number. Choose another prefix.`);
    return { numbering, next, minimum, nextKey: formatTicketKey(numbering, year, next) };
}

/** Saves a numbering change together with its counter, so the next ticket continues above every existing key. */
export async function saveTicketNumbering(tx: Prisma.TransactionClient, change: TicketNumberingChange, year = new Date().getFullYear()) {
    await lockTicketNumbering(tx);
    const { numbering, next } = await previewTicketNumbering(tx, change, year);
    for (const [key, value] of [['ticket_key_style', numbering.style], ['ticket_key_prefix', numbering.prefix]]) {
        await tx.appSetting.upsert({ where: { key }, update: { value }, create: { key, value } });
    }
    await saveCounter(tx, numbering, year, next - 1);
}
