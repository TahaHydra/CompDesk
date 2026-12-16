import { createRequire } from 'node:module';

const { convert } = createRequire(import.meta.url)('html-to-text') as { convert: (html: string, options: object) => string };

export const text = (value: unknown) => typeof value === 'string' ? value.replaceAll('\0', '').trim() : '';

const htmlTag = /<(?:\/?[a-z][a-z0-9:-]*(?:\s[^<>]*)?\/?>|!--)/i;
const textOptions = {
    wordwrap: false,
    limits: { maxInputLength: Infinity },
    selectors: [
        { selector: 'a', options: { ignoreHref: true } },
        { selector: 'table', format: 'dataTable', options: { uppercaseHeaderCells: false } },
        ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(selector => ({ selector, options: { uppercase: false } })),
        ...['img', 'script', 'style', 'iframe', 'object', 'template'].map(selector => ({ selector, format: 'skip' })),
    ],
};

// A name or title is plain text, never markup. GLPI 10 stored its <, > and & as entities, and older rows hold others.
// Each complete entity is decoded once, so an entity a person typed on purpose stays as typed.
export function nameText(value: unknown) {
    return text(value).replace(/&(?:#\d{2,7}|#x[0-9a-f]{2,6}|[a-z][a-z0-9]{1,31});/gi, entity => convert(entity, textOptions) || entity)
        .replace(/\u00a0/g, ' ').trim();
}

// Rich text. GLPI 11 stores the markup itself. GLPI 10 stored it with <, > and & as &#60;, &#62; and &#38;, and
// earlier versions with < and > as &lt; and &gt;. Only a value without real tags can carry such a layer, and it is
// undone exactly once: a tag that a person typed as visible text is escaped a second time and stays visible.
function preparedHtml(value: unknown): { html: string; markup: boolean } {
    let html = text(value);
    if (!/[<&]/.test(html)) return { html, markup: false };
    let markup = htmlTag.test(html);
    if (!markup) {
        if (/&#(?:60|62|38);/.test(html)) html = html.replace(/&#(60|62|38);/g, (_, code) => String.fromCharCode(Number(code)));
        else if (/&lt;(?:\/?[a-z][a-z0-9:-]*(?:\s[^<>&]*)?\/?&gt;|!--)/i.test(html)) html = html.replace(/&(lt|gt);/g, (_, name) => name === 'lt' ? '<' : '>');
        markup = htmlTag.test(html);
        // Without markup every < is text and every line break counts, as GLPI shows it.
        if (!markup) html = html.replace(/</g, '&lt;').replace(/\r\n?|\n/g, '<br>');
    }
    // An & that does not start a complete entity is text: "?id=5&notify=1" must not become "¬ify=1".
    return { html: html.replace(/&(?!(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});)/gi, '&amp;'), markup };
}

/** The HTML of a GLPI text as a browser would read it, or null when the text has no markup. */
export function glpiHtml(value: unknown): string | null {
    const { html, markup } = preparedHtml(value);
    return markup ? html : null;
}

export function plain(value: unknown): string {
    const source = text(value);
    if (!/[<&]/.test(source)) return source.replace(/\r\n?/g, '\n');
    const { html } = preparedHtml(value);
    return convert(html, textOptions).replace(/\u00a0/g, ' ').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').replace(/^\n+/, '').trimEnd();
}
