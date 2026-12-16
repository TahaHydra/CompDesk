const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Whether any of these texts contains every word that was typed, whatever the capitals and accents. */
export function matchesSearch(search: string, ...texts: Array<string | null | undefined>) {
    const words = plain(search.trim()).split(/\s+/).filter(Boolean);
    return !words.length || texts.some((text) => { const value = plain(text ?? ''); return words.every((word) => value.includes(word)); });
}
