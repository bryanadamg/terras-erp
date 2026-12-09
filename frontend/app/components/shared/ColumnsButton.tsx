'use client';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
// cells stay untouched. Remembered per user (the `table_cols_<id>` preference),
// by header label, and cached in localStorage so a reload hides them before
// the first paint instead of flashing them until the preference arrives.
// ponytail: a row holding a colspan cell (detail panel, empty state, group band,
// totals) keeps all its cells; key by a column id if a table needs those exact.

const labelOf = (th: Element) => (th.textContent || '').replace(/[▲▼]/g, '').trim();

/** The stylesheet hiding the `hidden` labels' columns (1-based nth-child) of the table. */
export function hideCss(table: string, labels: string[], hidden: string[]): string {
    const scope = `table[data-cols="${table}"]`;
    const sel = labels.flatMap((l, i) => (l && hidden.includes(l) ? [
        `${scope} > :is(thead,tbody,tfoot) > tr:not(:has(> [colspan])) > :nth-child(${i + 1})`,
        `${scope} > colgroup > col:nth-child(${i + 1})`,
    ] : []));
    return sel.length ? `${sel.join(',\n')} { display: none; }` : '';
}

export default function ColumnsButton({ table }: { table: string }) {
    const { authFetch } = useData();
    const { t } = useLanguage();
    const [hidden, setHidden] = useState<string[]>([]);
    const [labels, setLabels] = useState<string[]>([]);
    const [open, setOpen] = useState(false);
    const wrap = useRef<HTMLSpanElement>(null);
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
        const next = row ? Array.from(row.children).map(labelOf) : [];
        // eslint-disable-next-line react-hooks/set-state-in-effect
        if (next.join('\u0001') !== labels.join('\u0001')) setLabels(next);
    });

    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);

    const save = (next: string[]) => {
        apply(next);
        authFetch(prefUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: next }),
        }).catch(() => {});
    };
    const toggle = (l: string) => save(hidden.includes(l) ? hidden.filter(h => h !== l) : [...hidden, l]);

    const named = labels.filter(Boolean);
    const hiddenCount = named.filter(l => hidden.includes(l)).length;

    return (
        <span ref={wrap} style={{ position: 'relative', display: 'inline-block' }}>
            <style>{hideCss(table, labels, hidden)}</style>
            <ToolbarButton icon="bi-layout-three-columns" onClick={() => setOpen(o => !o)} title={t('columns')}>
                {t('columns')}{hiddenCount ? ` (${hiddenCount} ${t('columns_hidden')})` : ''}
            </ToolbarButton>
            {open && (
                <div role="menu" style={xpPanel({
                    position: 'absolute', top: '100%', right: 0, marginTop: 2, zIndex: OVERLAY_Z,
                    minWidth: 180, maxHeight: 360, overflowY: 'auto', padding: 4,
                    fontFamily: xpFont, fontSize: 11, boxShadow: '2px 2px 4px rgba(0,0,0,0.25)',
                })}>
                    {named.map(l => (
                        <label key={l} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 4px', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                            <input type="checkbox" checked={!hidden.includes(l)} onChange={() => toggle(l)} />
                            {l}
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
        </span>
    );
}
