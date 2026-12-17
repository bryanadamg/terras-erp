import type { Band, FieldSpec, GridItem, PrintLayout } from './types';

/**
 * Insert into a saved layout the default bands and table columns added after it
 * was saved (`since` later than `savedAt`), each after the neighbour that
 * precedes it in the default. Without this a new print section never reaches a
 * client who once customised the document — they ask for it, we ship it, and
 * their print stays as it was.
 *
 * A new keyvalue row, or a new field in a grid cell's stack, goes in only beside
 * the field before it in the default (its anchor) — a size-change reason belongs
 * under SIZE, and a client who took SIZE off the label wants neither.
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
        if (b.type === 'keyvalue' && def?.type === 'keyvalue') {
            let rows = b.rows;
            def.rows.forEach((r, i) => {
                const at = i > 0 ? rows.findIndex(x => x.field === def.rows[i - 1].field) : -1;
                if (isNew(r.since) && at >= 0 && !rows.some(x => x.field === r.field)) {
                    rows = [...rows.slice(0, at + 1), r, ...rows.slice(at + 1)];
                }
            });
            if (rows === b.rows) return b;
            changed = true;
            return { ...b, rows };
        }
        if (b.type === 'grid' && def?.type === 'grid') {
            let items = b.items;
            const has = (field: string) => items.some(it => it.field === field || it.stack?.some(s => s.field === field));
            def.items.forEach(d => d.stack?.forEach((spec, j) => {
                if (!isNew(spec.since) || j === 0 || has(spec.field)) return;
                const anchor = d.stack![j - 1].field;
                const idx = items.findIndex(it => (it.stack ? it.stack.some(s => s.field === anchor) : it.field === anchor));
                if (idx < 0) return;
                const it = items[idx];
                let stack: FieldSpec[];
                let cell: GridItem;
                if (it.stack) {
                    stack = it.stack;
                    cell = it;
                } else {
                    // A single-field cell becomes a stack: its field styling moves onto
                    // the stacked spec, its placement stays on the cell.
                    const { col, span, row, rowSpan, valign, stackGap, field, ...look } = it;
                    stack = [{ field: field as string, ...look }];
                    cell = { col, span, row, rowSpan, valign, stackGap: stackGap ?? d.stackGap };
                }
                const k = stack.findIndex(s => s.field === anchor);
                items = items.map((x, n) => n === idx ? { ...cell, stack: [...stack.slice(0, k + 1), spec, ...stack.slice(k + 1)] } : x);
            }));
            if (items === b.items) return b;
            changed = true;
            return { ...b, items };
        }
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
