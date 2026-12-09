'use client';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toLayoutPx } from '@bryanadamg/terras-ui/scale';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useUser } from '../../context/UserContext';
import { API_BASE } from './apiBase';
import { ToolbarButton } from './shellTheme';
import { xpPanel, xpFont } from './xpTheme';
import { OVERLAY_Z } from './zLayers';

// Excel-style "hide column" for a hand-written list <table>: tag the table
// `data-cols="<id>"` and put <ColumnsButton table="<id>" /> in its toolbar.
// Columns are read from the table's last header row (unlabelled ones — chevron,
// checkbox, actions — can't be hidden) and hidden by CSS, so the view's own
// cells stay untouched. Right-clicking a labelled header offers "Hide" too.
// Remembered per user (the `table_cols_<id>` preference) by column key — the
// header cell's `data-col`, else its text. A header written with t() needs a
// `data-col`, or switching EN/ID changes its key and the column reappears.
// Cached in localStorage so a reload hides them before the first paint instead
// of flashing them until the preference arrives.
// ponytail: a row holding a colspan cell (detail panel, empty state, group band,
// totals) keeps all its cells.

const labelOf = (th: Element) => (th.textContent || '').replace(/[▲▼]/g, '').trim();

/** One header cell: what's saved (`key`) and what the menus show (`label`).
 *  Unlabelled cells get key '' and can't be hidden. */
type Col = { key: string; label: string };
const colOf = (th: Element): Col => {
    const label = labelOf(th);
    return { key: label ? th.getAttribute('data-col') || label : '', label };
};

const isHidden = (keys: string[], hidden: string[]) => keys.map(k => !!k && hidden.includes(k));
const MARK = 'var(--terras-accent, #1f4fd1)';

/** The stylesheet hiding the `hidden` keys' columns (1-based nth-child) of the
 *  table, plus Excel's marker: a bar on the header border where a run of hidden
 *  columns sits — right edge of the column before it, or left edge of the first
 *  shown column when the run leads the table. !important: cells carry inline styles. */
export function hideCss(table: string, keys: string[], hidden: string[]): string {
    const scope = `table[data-cols="${table}"]`;
    const h = isHidden(keys, hidden);
    const sel = h.flatMap((hid, i) => (hid ? [
        `${scope} > :is(thead,tbody,tfoot) > tr:not(:has(> [colspan])) > :nth-child(${i + 1})`,
        `${scope} > colgroup > col:nth-child(${i + 1})`,
    ] : []));
    if (!sel.length) return '';
    const marks: Record<number, string[]> = {};
    h.forEach((hid, i) => {
        if (!hid || h[i - 1]) return; // only the start of a hidden run
        if (i > 0) { (marks[i - 1] ??= []).push(`inset -3px 0 0 ${MARK}`); return; }
        const next = h.findIndex(x => !x);
        if (next >= 0) (marks[next] ??= []).push(`inset 3px 0 0 ${MARK}`);
    });
    return [
        `${sel.join(',\n')} { display: none !important; }`,
        ...Object.entries(marks).map(([i, sh]) =>
            `${scope} > thead > tr:last-child > :nth-child(${+i + 1}) { box-shadow: ${sh.join(', ')} !important; }`),
    ].join('\n');
}

/** Indexes of the hidden columns directly either side of column `i`. */
export function hiddenBeside(keys: string[], hidden: string[], i: number): number[] {
    const h = isHidden(keys, hidden);
    const out: number[] = [];
    for (let j = i - 1; j >= 0 && h[j]; j--) out.unshift(j);
    for (let j = i + 1; j < h.length && h[j]; j++) out.push(j);
    return out;
}

export default function ColumnsButton({ table }: { table: string }) {
    const { authFetch } = useData();
    const { t } = useLanguage();
    const [hidden, setHidden] = useState<string[]>([]);
    const [cols, setCols] = useState<Col[]>([]);
    const keys = cols.map(c => c.key);
    const [open, setOpen] = useState(false);
    /** The header right-click menu: which column, at which point. */
    const [ctx, setCtx] = useState<{ col: Col; index: number; x: number; y: number } | null>(null);
    const wrap = useRef<HTMLSpanElement>(null);
    const ctxMenu = useRef<HTMLDivElement>(null);
    const prefUrl = `${API_BASE}/preferences/table_cols_${table}`;
    // Per user: a shared shop-floor PC must not show one user's choice to the next.
    const userId = useUser().currentUser?.id;
    const cacheKey = userId ? `table_cols:${userId}:${table}` : null;
    const fromServer = useRef(false);

    const apply = (next: string[]) => {
        setHidden(next);
        if (cacheKey) try { localStorage.setItem(cacheKey, JSON.stringify(next)); } catch { /* storage full/blocked */ }
    };

    // Before paint, so a reload never shows the hidden columns.
    useLayoutEffect(() => {
        if (!cacheKey || fromServer.current) return;
        try {
            const v = JSON.parse(localStorage.getItem(cacheKey) || 'null');
            // eslint-disable-next-line react-hooks/set-state-in-effect
            if (Array.isArray(v)) setHidden(v);
        } catch { /* bad cache entry: the server answer replaces it */ }
    }, [cacheKey]);

    // The server stays the truth (a change made on another PC wins over the cache).
    useEffect(() => {
        if (!cacheKey) return;
        authFetch(prefUrl)
            // 404 = never saved = nothing hidden; any other failure keeps the cache.
            .then((r: Response) => (r.ok ? r.json() : r.status === 404 ? { value: [] } : Promise.reject(r.status)))
            .then((d: any) => {
                fromServer.current = true;
                apply(Array.isArray(d?.value) ? d.value : []);
            })
            .catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authFetch, prefUrl, cacheKey]);

    // Re-read the header on every render — this re-renders with its view, so a
    // permission-gated or late-mounted column is picked up. One row of reads.
    // The equality guard stops the loop the lint rules warn about.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useLayoutEffect(() => {
        const row = document.querySelector(`table[data-cols="${table}"] > thead > tr:last-child`);
        const next = row ? Array.from(row.children).map(colOf) : [];
        const sig = (c: Col[]) => c.map(x => `${x.key}\u0002${x.label}`).join('\u0001');
        // eslint-disable-next-line react-hooks/set-state-in-effect
        if (sig(next) !== sig(cols)) setCols(next);
    });

    // Dragged widths were measured for the old set of columns (a hidden one froze
    // at 0): ResizableTable resets them on this event.
    const hiddenKey = hidden.join('\u0001');
    useEffect(() => {
        document.querySelector(`table[data-cols="${table}"]`)
            ?.dispatchEvent(new Event('terras-columns-change', { bubbles: true }));
    }, [table, hiddenKey]);

    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);

    // Excel's right-click > Hide on a header cell. Delegated from the document so
    // a table that remounts (tab switch, reload) needs no re-binding. Unlabelled
    // cells keep the browser's own menu unless a hidden column sits beside them.
    useEffect(() => {
        const onMenu = (e: MouseEvent) => {
            const th = (e.target as Element | null)?.closest?.('th');
            const row = th?.parentElement;
            const head = row?.parentElement;
            if (!th || !head || head.tagName !== 'THEAD' || row !== head.lastElementChild) return;
            if (!head.parentElement?.matches(`table[data-cols="${table}"]`)) return;
            const col = colOf(th);
            const index = Array.prototype.indexOf.call(row.children, th);
            if (!col.key && !hiddenBeside(keys, hidden, index).length) return;
            e.preventDefault();
            // eslint-disable-next-line no-restricted-syntax -- converted with toLayoutPx right here
            setCtx({ col, index, x: toLayoutPx(e.clientX), y: toLayoutPx(e.clientY) });
        };
        document.addEventListener('contextmenu', onMenu);
        return () => document.removeEventListener('contextmenu', onMenu);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [table, cols, hidden]);

    useEffect(() => {
        if (!ctx) return;
        const close = (e: Event) => {
            if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
            if (e.type === 'mousedown' && ctxMenu.current?.contains(e.target as Node)) return;
            setCtx(null);
        };
        document.addEventListener('mousedown', close);
        document.addEventListener('keydown', close);
        window.addEventListener('scroll', close, true);
        window.addEventListener('resize', close);
        return () => {
            document.removeEventListener('mousedown', close);
            document.removeEventListener('keydown', close);
            window.removeEventListener('scroll', close, true);
            window.removeEventListener('resize', close);
        };
    }, [ctx]);

    const save = (next: string[]) => {
        apply(next);
        authFetch(prefUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: next }),
        }).catch(() => {});
    };
    const toggle = (k: string) => save(hidden.includes(k) ? hidden.filter(h => h !== k) : [...hidden, k]);

    const named = cols.filter(c => c.key);
    const menuItem: React.CSSProperties = {
        display: 'block', width: '100%', padding: '3px 8px', textAlign: 'left',
        border: 'none', cursor: 'pointer', fontFamily: xpFont, fontSize: 11, whiteSpace: 'nowrap',
    };
    const hiddenCount = named.filter(c => hidden.includes(c.key)).length;

    return (
        <span ref={wrap} style={{ position: 'relative', display: 'inline-block' }}>
            <style>{hideCss(table, keys, hidden)}</style>
            <ToolbarButton icon="bi-layout-three-columns" onClick={() => setOpen(o => !o)} title={t('columns')}>
                {t('columns')}{hiddenCount ? ` (${hiddenCount} ${t('columns_hidden')})` : ''}
            </ToolbarButton>
            {open && (
                <div role="menu" style={xpPanel({
                    position: 'absolute', top: '100%', right: 0, marginTop: 2, zIndex: OVERLAY_Z,
                    minWidth: 180, maxHeight: 360, overflowY: 'auto', padding: 4,
                    fontFamily: xpFont, fontSize: 11, boxShadow: '2px 2px 4px rgba(0,0,0,0.25)',
                })}>
                    {named.map(c => (
                        <label key={c.key} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                            <input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => toggle(c.key)} />
                            {c.label}
                        </label>
                    ))}
                    {hiddenCount > 0 && (
                        <button type="button" onClick={() => save([])}
                            style={{ display: 'block', width: '100%', marginTop: 4, padding: '2px 4px', textAlign: 'left', background: 'none', border: 'none', borderTop: '1px solid #c0c0c0', color: '#0645ad', cursor: 'pointer', fontFamily: xpFont, fontSize: 11 }}>
                            {t('show_all_columns')}
                        </button>
                    )}
                </div>
            )}
            {ctx && createPortal(
                <div ref={ctxMenu} role="menu" style={xpPanel({
                    position: 'fixed', left: ctx.x, top: ctx.y, zIndex: OVERLAY_Z, padding: 2,
                    minWidth: 160, boxShadow: '2px 2px 4px rgba(0,0,0,0.25)',
                })}>
                    {ctx.col.key && (
                        <button type="button" role="menuitem" style={menuItem} className="terras-menu-item"
                            onClick={() => { save([...hidden.filter(h => h !== ctx.col.key), ctx.col.key]); setCtx(null); }}>
                            <i className="bi bi-eye-slash" style={{ marginRight: 6 }} />
                            {t('hide_column')} &ldquo;{ctx.col.label}&rdquo;
                        </button>
                    )}
                    {hiddenBeside(keys, hidden, ctx.index).map(j => cols[j]).map(c => (
                        <button key={c.key} type="button" role="menuitem" style={menuItem} className="terras-menu-item"
                            onClick={() => { save(hidden.filter(h => h !== c.key)); setCtx(null); }}>
                            <i className="bi bi-eye" style={{ marginRight: 6 }} />
                            {t('show_column')} &ldquo;{c.label}&rdquo;
                        </button>
                    ))}
                    {hiddenCount > 0 && (
                        <button type="button" role="menuitem" style={menuItem} className="terras-menu-item"
                            onClick={() => { save([]); setCtx(null); }}>
                            <i className="bi bi-eye" style={{ marginRight: 6 }} />
                            {t('show_all_columns')}
                        </button>
                    )}
                </div>,
                document.body,
            )}
        </span>
    );
}
