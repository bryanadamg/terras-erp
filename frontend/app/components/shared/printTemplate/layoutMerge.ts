import type { Band, PrintLayout } from './types';

/**
 * Insert into a saved layout the default bands and table columns added after it
 * was saved (`since` later than `savedAt`), each after the neighbour that
 * precedes it in the default. Without this a new print section never reaches a
 * client who once customised the document — they ask for it, we ship it, and
 * their print stays as it was.
 */
export function withNewDefaults(saved: PrintLayout, builtIn: PrintLayout, savedAt: string | null | undefined): PrintLayout {
    const isNew = (since?: string) => !!since && (!savedAt || savedAt.slice(0, 10) < since);
    // Insert `item` after the last of `before` (default-order ids) present in `list`.
    const insert = <T,>(list: T[], item: T, key: (t: T) => string, before: string[]): T[] => {
        const at = before.map(k => list.findIndex(t => key(t) === k)).reduce((m, i) => Math.max(m, i), -1);
        return [...list.slice(0, at + 1), item, ...list.slice(at + 1)];
    };
    let changed = false;
    let bands: Band[] = saved.bands.map(b => {
        const def = builtIn.bands.find(d => d.id === b.id);
        if (b.type !== 'table' || def?.type !== 'table' || def.source !== b.source) return b;
        let columns = b.columns;
        def.columns.forEach((col, i) => {
            if (isNew(col.since) && !columns.some(c => c.field === col.field)) {
                columns = insert(columns, col, c => c.field, def.columns.slice(0, i).map(c => c.field));
            }
        });
        if (columns === b.columns) return b;
        changed = true;
        return { ...b, columns };
    });
    builtIn.bands.forEach((band, i) => {
        if (isNew(band.since) && !bands.some(b => b.id === band.id)) {
            bands = insert(bands, band, b => b.id, builtIn.bands.slice(0, i).map(b => b.id));
            changed = true;
        }
    });
    // Same object back when nothing was added, so callers memoising on it stay stable.
    return changed ? { ...saved, bands } : saved;
}
