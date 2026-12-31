import { useEffect } from 'react';

// Desktop lists are wide tables (up to 1,900px). On a phone each row becomes a
// card instead: this stamps every cell with its column's label and role, and
// globals.css ("PHONE CARDS") does the laying out. Only `data-*` attributes React
// never sets are written, so it can't fight a re-render.
//
// Opt a table out with `data-no-cards` on it or any parent: calendars,
// spreadsheets and print previews, whose grid IS the content.

/** Fewer columns than this fit a phone as an ordinary table. */
const MIN_COLS = 4;
const SKIP = '[data-no-cards], .tpl-print-portal';
const BLANK = /^[\s\u2014\u2013-]*$/;
/** What makes a cell without text still worth showing. */
const CONTENT = 'input, button, select, textarea, svg, img, i, [style*="background"]';

const put = (el: HTMLElement, key: string, value: string) => {
    if (el.dataset[key] !== value) el.dataset[key] = value;
};

export function stampTable(table: HTMLTableElement) {
    const heads = table.tHead?.rows;
    const labels: string[] = [];
    if (heads?.length === 1 && !table.closest(SKIP)) {
        for (const th of Array.from(heads[0].cells)) {
            labels.push((th.textContent || '').replace(/[▲▼↑↓]/g, '').trim());
            for (let i = 1; i < th.colSpan; i++) labels.push('');
        }
    }
    if (labels.length < MIN_COLS) {
        delete table.dataset.cards;
        return;
    }
    // Sorting and select-all live in the header, so it stays (as a strip) when it has either.
    put(table, 'cards', table.tHead!.querySelector('[aria-sort], input') ? 'head' : 'plain');
    // "#" is a column, not a name.
    const title = labels.findIndex(l => l.length > 1);

    for (const group of [...Array.from(table.tBodies), ...(table.tFoot ? [table.tFoot] : [])]) {
        // Rows each column is still covered for by a rowSpan above (sales order lines).
        const covered: number[] = [];
        for (const row of Array.from(group.rows)) {
            let col = 0;
            for (const cell of Array.from(row.cells)) {
                while (covered[col] > 0) covered[col++]--;
                const label = labels[col] || '';
                const role = cell.colSpan > 1 && cell.colSpan >= labels.length / 2 ? 'full'
                    : col === title ? 'title'
                    : BLANK.test(cell.textContent || '') && !cell.querySelector(CONTENT) ? 'empty'
                    : col < title && !label ? 'lead'
                    : !label || /^actions?$/i.test(label) ? 'actions'
                    : 'field';
                put(cell, 'cell', role);
                put(cell, 'label', role === 'field' ? label : '');
                for (let i = 0; i < cell.colSpan; i++) covered[col++] = cell.rowSpan - 1;
            }
            for (; col < covered.length; col++) if (covered[col] > 0) covered[col]--;
        }
    }
}

/** Keeps every table on the phone stamped while the calling component is mounted. */
export function useTableCards() {
    useEffect(() => {
        let frame = 0;
        const run = () => {
            frame = 0;
            document.querySelectorAll('table').forEach(stampTable);
        };
        const queue = () => { frame ||= requestAnimationFrame(run); };
        // Attribute changes are not observed, so stamping can't trigger itself.
        const observer = new MutationObserver(queue);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        queue();
        return () => { observer.disconnect(); cancelAnimationFrame(frame); };
    }, []);
}
