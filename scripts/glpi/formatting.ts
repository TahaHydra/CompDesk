import type { Prisma, PrismaClient } from '@prisma/client';
import type { RichDocument } from '@/lib/rich-text';
import { migrationId } from './mapping';
import { glpiRichText } from './rich';
import type { SourceData } from './source';
import { plain } from './text';

/** One imported text that can get its formatting back. */
export interface FormattingChange {
    kind: 'description' | 'follow-up';
    id: string;
    ticket: string;
    before: string;
    after: string;
    document: RichDocument;
}

export interface FormattingCounts {
    descriptions: number;
    followUps: number;
    /** Already has a formatted version, from this command or from someone who edited it. */
    formatted: number;
    /** No longer the text that was imported, so it is left alone. */
    changed: number;
}

type Pages = () => AsyncIterable<SourceData>;

/**
 * Compares the imported texts with their original in GLPI and yields the ones to change. Nothing is
 * written here. A text counts only if it is still exactly what today's importer stores as plain text.
 */
export async function* formattingChanges(db: PrismaClient, pages: Pages, source: string, counts: FormattingCounts, onlyTicket?: string): AsyncGenerator<FormattingChange> {
    for await (const page of pages()) {
        const originals = new Map((page.get('tickets') ?? []).map(row => [migrationId(source, 'ticket', row.id), row]));
        const tickets = await db.ticket.findMany({
            where: { id: { in: onlyTicket ? [onlyTicket].filter(id => originals.has(id)) : [...originals.keys()] } },
            select: { id: true, key: true, description: true, descriptionRich: true }, orderBy: { key: 'asc' },
        });
        const keys = new Map(tickets.map(ticket => [ticket.id, ticket.key]));
        for (const ticket of tickets) {
            const original = originals.get(ticket.id)!.content;
            const formatted = glpiRichText(original);
            if (!formatted) continue;
            if (ticket.descriptionRich !== null) counts.formatted++;
            else if (ticket.description === null || ticket.description !== plain(original)) counts.changed++;
            else {
                counts.descriptions++;
                yield { kind: 'description', id: ticket.id, ticket: ticket.key, before: ticket.description, after: formatted.text, document: formatted.document };
            }
        }
        const followUps = new Map((page.get('itilfollowups') ?? []).flatMap(row => {
            const ticketId = migrationId(source, 'ticket', Number(row.items_id));
            return keys.has(ticketId) ? [[migrationId(source, 'event', `${row.items_id}/follow-up/${row.id}`), row] as const] : [];
        }));
        const events = await db.timelineEvent.findMany({
            where: { id: { in: [...followUps.keys()] }, deletedAt: null }, select: { id: true, ticketId: true, content: true, metadata: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        for (const event of events) {
            const original = followUps.get(event.id)!.content;
            const formatted = glpiRichText(original);
            if (!formatted) continue;
            const metadata = (event.metadata ?? {}) as Prisma.JsonObject;
            if (metadata.rich) counts.formatted++;
            else if (metadata.edited || event.content === null || event.content !== plain(original)) counts.changed++;
            else {
                counts.followUps++;
                yield { kind: 'follow-up', id: event.id, ticket: keys.get(event.ticketId)!, before: event.content, after: formatted.text, document: formatted.document };
            }
        }
    }
}

/**
 * Stores one formatted version with its plain text in a single statement, so the two can never be
 * apart. Written in SQL because Prisma would also set the date of the last change. The conditions
 * are checked again by the database: a text that someone changed meanwhile is left alone.
 */
export async function applyFormatting(db: Pick<PrismaClient, '$executeRaw'>, change: FormattingChange): Promise<boolean> {
    const document = JSON.stringify(change.document);
    const written = change.kind === 'description'
        ? await db.$executeRaw`UPDATE "tickets" SET "description" = ${change.after}, "description_rich" = ${document}::jsonb
            WHERE "id" = ${change.id} AND "description" = ${change.before} AND "description_rich" IS NULL`
        : await db.$executeRaw`UPDATE "timeline_events" SET "content" = ${change.after}, "metadata" = jsonb_set(COALESCE("metadata", '{}'::jsonb), '{rich}', ${document}::jsonb)
            WHERE "id" = ${change.id} AND "content" = ${change.before} AND "deleted_at" IS NULL
            AND NOT COALESCE("metadata", '{}'::jsonb) ?| ARRAY['rich', 'edited']`;
    return written === 1;
}

const shown = (text: string) => text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').split('\n').map(line => `    ${line}`).join('\n');

/** The tree of a document on a few lines, such as `blockquote > paragraph: "From: …" (bold)`. */
export function outline(document: RichDocument): string {
    const lines: string[] = [];
    const visit = (node: { type: string; text?: string; marks?: { type: string }[]; content?: unknown[] }, depth: number) => {
        if (node.type === 'text') {
            lines.push(`${'  '.repeat(depth)}"${(node.text ?? '').slice(0, 80)}"${node.marks?.length ? ` (${node.marks.map(mark => mark.type).join(', ')})` : ''}`);
            return;
        }
        lines.push('  '.repeat(depth) + node.type);
        for (const child of node.content ?? []) visit(child as never, depth + 1);
    };
    for (const block of document.content) visit(block as never, 0);
    return lines.join('\n');
}

export async function backfillFormatting(db: PrismaClient, pages: Pages, options: {
    source: string;
    ticket?: string;
    log: (message: string) => void;
    /** Asked once the changes are known. Without it, or when it says no, nothing is written. */
    confirm?: (changes: number) => Promise<boolean>;
}) {
    const { source, ticket, log, confirm } = options;
    let onlyTicket: string | undefined;
    if (ticket !== undefined) {
        const record = await db.ticket.findUnique({ where: { key: ticket }, select: { id: true } });
        if (!record) throw new Error(`No CompDesk ticket has the key ${ticket}.`);
        onlyTicket = record.id;
    }
    const counts: FormattingCounts = { descriptions: 0, followUps: 0, formatted: 0, changed: 0 };
    for await (const change of formattingChanges(db, pages, source, counts, onlyTicket)) {
        if (!onlyTicket) continue;
        log(`\n${change.ticket} · ${change.kind}\n  Before\n${shown(change.before)}\n  After\n${shown(change.after)}\n  Formatting\n${shown(outline(change.document))}`);
    }
    const found = counts.descriptions + counts.followUps;
    log(`\n  ${counts.descriptions} ticket description(s) and ${counts.followUps} follow-up(s) can get their formatting back.`
        + `\n  ${counts.formatted} already have a formatted version. ${counts.changed} are no longer the imported text and stay as they are.`);
    if (!found || !confirm || !await confirm(found)) return { ...counts, written: 0, skipped: 0 };
    let written = 0;
    let skipped = 0;
    const again: FormattingCounts = { descriptions: 0, followUps: 0, formatted: 0, changed: 0 };
    for await (const change of formattingChanges(db, pages, source, again, onlyTicket)) {
        if (await applyFormatting(db, change)) written++;
        else skipped++;
    }
    log(`\n  ${written} record(s) updated.${skipped ? ` ${skipped} changed meanwhile and were left alone.` : ''}`);
    return { ...counts, written, skipped };
}
