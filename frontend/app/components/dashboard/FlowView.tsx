'use client';

import Link from 'next/link';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useUser } from '../../context/UserContext';
import { API_BASE } from '../shared/apiBase';
import { StatusCountPill, XPEmptyState } from '../shared/xpTheme';
import { TintCard } from '../shared/RequestDetailPanel';
import { centerTypeRank } from '../shared/workCenterTree';

/**
 * The mill as stations joined by the routes its BOMs follow — the landing view
 * every role shares. Each card says just enough to decide whether to go in;
 * clicking it opens that station's own page (monitor or work queue), which stays
 * the place for detail. Columns come from the links themselves (a station sits
 * one column right of its furthest feeder), so a new station or route lays
 * itself out without code changes. Shape: GET /dashboard/flow.
 */

type Station = {
    id: string; code: string; name: string; center_type: string;
    machines: { id: string; running: boolean }[];
    counts?: Record<string, number>;
};
type Flow = {
    stations: Station[];
    links: { from: string; to: string; weight: number }[];
    orders: { open: number; late: number; ready: number } | null;
    dispatch: { packing_open: number; shipments_staged: number } | null;
};

// Same order as the Work Queue's verdict chips.
const VERDICTS = ['RUNNING', 'STAGED', 'READY', 'PARTIAL', 'WAITING_UPSTREAM', 'SHORT', 'NO_MATERIALS', 'NOT_RELEASED'];
const ORDERS = '__orders', DISPATCH = '__dispatch';
// TintCard's body has no side padding of its own; the chips need room off the edge.
const BODY: React.CSSProperties = { padding: '8px 10px 10px' };

/** Station → the page its people already live on. */
function hrefOf(s: Station): string {
    const ct = (s.center_type || '').toUpperCase();
    if (ct === 'WEAVING' || ct === 'TENUN') return '/weaving-monitor';
    if (ct === 'DYEING' || ct === 'CELUP') return '/dyeing-monitor';
    // ponytail: packing is a GENERAL type with no center_type of its own; matched by name.
    if (/pack/i.test(s.name)) return '/packing';
    return `/work-queue?center_type=${encodeURIComponent(ct)}`;
}

function toneOf(s: Station): 'red' | 'amber' | 'green' | 'gray' {
    const c = s.counts || {};
    const running = s.machines.filter(m => m.running).length;
    if (c.SHORT) return 'red';
    // Work could start and a machine stands idle: the one thing worth a click.
    if (((c.READY || 0) + (c.STAGED || 0)) > 0 && running < s.machines.length) return 'amber';
    return running ? 'green' : 'gray';
}

/**
 * Columns by longest feeder chain, then a shared set of rows across all columns:
 * each station takes the row nearest the weighted middle of its neighbours, so a
 * card sits level with what feeds it and lines run across, not up and down.
 * Stations on no route go to a tray.
 */
function layout(flow: Flow) {
    const linked = new Set(flow.links.flatMap(l => [l.from, l.to]));
    const byId = new Map(flow.stations.map(s => [s.id, s]));
    const rank = new Map([...linked].map(id => [id, 0]));
    // Relax n times: a longest path is at most n-1 hops, and the cap stops a BOM cycle looping forever.
    for (let i = 0; i < linked.size; i++) {
        for (const l of flow.links) {
            if ((rank.get(l.to) ?? 0) < (rank.get(l.from) ?? 0) + 1) rank.set(l.to, Math.min((rank.get(l.from) ?? 0) + 1, linked.size));
        }
    }
    const cols: Station[][] = [];
    for (const [id, r] of rank) (cols[r] ||= []).push(byId.get(id)!);
    const dense = cols.filter(Boolean);
    const rows = Math.max(1, ...dense.map(c => c.length));

    // Start centred in mill order, then sweep: every station wants the row at the
    // link-weighted mean of its neighbours' rows; a column keeps its order by that
    // wish and takes the nearest free rows, never fewer than it needs below it.
    const row = new Map<string, number>();
    dense.forEach(col => {
        col.sort((a, b) => centerTypeRank(a.center_type) - centerTypeRank(b.center_type) || a.name.localeCompare(b.name));
        const top = Math.floor((rows - col.length) / 2);
        col.forEach((s, i) => row.set(s.id, top + i));
    });
    const wish = (id: string) => {
        let sum = 0, w = 0;
        for (const l of flow.links) {
            const other = l.to === id ? l.from : l.from === id ? l.to : null;
            if (other != null) { sum += row.get(other)! * l.weight; w += l.weight; }
        }
        return w ? sum / w : row.get(id)!;
    };
    for (let sweep = 0; sweep < 6; sweep++) {
        const order = sweep % 2 ? [...dense].reverse() : dense;
        for (const col of order) {
            const wishes = new Map(col.map(s => [s.id, wish(s.id)]));
            col.sort((a, b) => wishes.get(a.id)! - wishes.get(b.id)!);
            let prev = -1;
            col.forEach((s, i) => {
                const r = Math.min(Math.max(Math.round(wishes.get(s.id)!), prev + 1), rows - (col.length - i));
                row.set(s.id, r); prev = r;
            });
        }
    }
    const mid = (ids: string[]) => ids.length ? Math.round(ids.reduce((a, id) => a + row.get(id)!, 0) / ids.length) : Math.floor(rows / 2);
    const sources = dense[0]?.map(s => s.id) || [];
    const sinks = [...linked].filter(id => !flow.links.some(l => l.from === id));
    const tray = flow.stations.filter(s => !linked.has(s.id))
        .sort((a, b) => centerTypeRank(a.center_type) - centerTypeRank(b.center_type) || a.name.localeCompare(b.name));
    return { cols: dense, row, rows, ordersRow: mid(sources), dispatchRow: mid(sinks), sources, sinks, tray };
}

type Path = { d: string; w: number; dashed: boolean };

export default function FlowView() {
    const { authFetch, subscribeLiveEvents } = useData();
    const { currentUser } = useUser();
    const { t } = useLanguage();
    const [flow, setFlow] = useState<Flow | null>(null);
    const [paths, setPaths] = useState<Path[]>([]);
    const boxRef = useRef<HTMLDivElement>(null);
    const cardRefs = useRef(new Map<string, HTMLElement>());

    const load = useCallback(async () => {
        const res = await authFetch(`${API_BASE}/dashboard/flow`);
        if (res.ok) setFlow(await res.json());
    }, [authFetch]);
    useEffect(() => { load(); }, [load]);
    // The queue rebuild behind this is not free, so a burst of events costs one reload.
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => subscribeLiveEvents(['production', 'weaving', 'dyeing', 'stock'], () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(load, 1000);
    }), [subscribeLiveEvents, load]);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    const shape = useMemo(() => flow && layout(flow), [flow]);
    const mine = currentUser?.role?.allowed_work_center_types || [];

    // Lines are drawn from the cards' laid-out boxes. offset* is in layout px, so
    // the UI zoom needs no correction (the box is every card's offsetParent).
    const draw = useCallback(() => {
        if (!flow || !shape) return;
        const box = (id: string) => {
            const el = cardRefs.current.get(id);
            return el && { l: el.offsetLeft, r: el.offsetLeft + el.offsetWidth, t: el.offsetTop, h: el.offsetHeight };
        };
        const maxW = Math.max(1, ...flow.links.map(l => l.weight));
        const all = [
            ...flow.links.map(l => ({ from: l.from, to: l.to, w: 1.5 + 3.5 * Math.log(l.weight) / Math.log(maxW + 1), dashed: false })),
            ...shape.sources.map(id => ({ from: ORDERS, to: id, w: 1.25, dashed: true })),
            ...shape.sinks.map(id => ({ from: id, to: DISPATCH, w: 1.25, dashed: true })),
        ];
        // Each card's arrows leave (right edge) and arrive (left edge) at their own
        // point, ordered by where the other end sits, spread over the card's middle —
        // so three arrows into Setting read as three, not one thick blob.
        const midY = (id: string) => { const b = box(id); return b ? b.t + b.h / 2 : 0; };
        const port = (id: string, end: 'from' | 'to', e: typeof all[number]) => {
            const b = box(id)!;
            const peers = all.filter(x => x[end] === id)
                .sort((x, y) => midY(end === 'from' ? x.to : x.from) - midY(end === 'from' ? y.to : y.from));
            const span = Math.min(b.h * 0.6, 14 * (peers.length - 1));
            return b.t + b.h / 2 - span / 2 + (peers.length > 1 ? span * peers.indexOf(e) / (peers.length - 1) : 0);
        };
        setPaths(all.flatMap(e => {
            const a = box(e.from), b = box(e.to);
            if (!a || !b) return [];
            const y1 = port(e.from, 'from', e), y2 = port(e.to, 'to', e), mid = (a.r + b.l) / 2;
            return [{ d: `M${a.r},${y1} C${mid},${y1} ${mid},${y2} ${b.l - 6},${y2}`, w: e.w, dashed: e.dashed }];
        }));
    }, [flow, shape]);
    useLayoutEffect(() => {
        draw();
        const el = boxRef.current;
        if (!el) return;
        // Cards reflow (pills wrap) as the columns narrow, so watch them too, not just the canvas.
        const ro = new ResizeObserver(() => draw());
        ro.observe(el);
        cardRefs.current.forEach(c => ro.observe(c));
        return () => ro.disconnect();
    }, [draw]);

    if (!flow) return <div style={{ padding: 16 }}><XPEmptyState icon="bi-diagram-3" message={t('loading')} /></div>;
    if (!flow.stations.length) return <div style={{ padding: 16 }}><XPEmptyState icon="bi-diagram-3" message={t('flow_empty')} /></div>;

    const ref = (id: string) => (el: HTMLElement | null) => { if (el) cardRefs.current.set(id, el); else cardRefs.current.delete(id); };
    const card = (s: Station, cell?: React.CSSProperties) => {
        const running = s.machines.filter(m => m.running).length;
        const c = s.counts || {};
        const you = mine.includes(s.center_type);
        return (
            <Link key={s.id} href={hrefOf(s)} ref={ref(s.id)} title={t('flow_open_station')}
                style={{ display: 'block', position: 'relative', zIndex: 1, textDecoration: 'none', color: 'inherit', borderRadius: 6, ...cell,
                    outline: you ? '2px solid var(--terras-status-blue)' : undefined, outlineOffset: 2 }}>
                <TintCard tone={toneOf(s)} bodyStyle={BODY} title={<>{s.name}{you && <> · {t('flow_you')}</>}</>}
                    right={<span style={{ fontSize: 11, whiteSpace: 'nowrap', color: `var(--terras-chip-${toneOf(s)}-text)` }}><i className="bi bi-gear-fill" aria-hidden="true" /> {running}/{s.machines.length}</span>}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                        {VERDICTS.filter(v => c[v]).map(v => <StatusCountPill key={v} status={v} count={c[v]} />)}
                        {!VERDICTS.some(v => c[v]) && <span style={{ fontSize: 11, opacity: 0.7 }}>{t('flow_no_open_work')}</span>}
                    </div>
                </TintCard>
            </Link>
        );
    };
    const bookend = (id: string, href: string, title: string, tone: 'red' | 'blue', cell: React.CSSProperties, lines: React.ReactNode) => (
        <Link href={href} ref={ref(id)} style={{ display: 'block', position: 'relative', zIndex: 1, textDecoration: 'none', color: 'inherit', ...cell }}>
            <TintCard tone={tone} title={title} bodyStyle={BODY}><div style={{ fontSize: 11, lineHeight: 1.6 }}>{lines}</div></TintCard>
        </Link>
    );
    const off = flow.orders ? 2 : 1;   // grid lines are 1-based; the orders bookend takes column 1
    const at = (col: number, row: number): React.CSSProperties => ({ gridColumn: col, gridRow: row + 1, alignSelf: 'center', minWidth: 0 });

    return (
        // Fills the pane: columns share the width (never a sideways scroll), and the
        // canvas takes whatever height is left, spreading each column's cards down it.
        <div style={{ padding: 12, boxSizing: 'border-box', minHeight: '100%', display: 'flex', flexDirection: 'column' }}>
            <div ref={boxRef} style={{
                position: 'relative', flex: 1, minHeight: 320, padding: 16, display: 'grid', columnGap: 36, rowGap: 18,
                gridTemplateRows: `repeat(${shape!.rows}, auto)`, alignContent: 'space-evenly',
                gridTemplateColumns: [
                    flow.orders && 'minmax(0, 0.75fr)',
                    ...shape!.cols.map(() => 'minmax(0, 1fr)'),
                    flow.dispatch && 'minmax(0, 0.75fr)',
                ].filter(Boolean).join(' '),
                backgroundImage: 'radial-gradient(color-mix(in srgb, currentColor 18%, transparent) 1px, transparent 1px)',
                backgroundSize: '14px 14px',
            }}>
                <svg aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' }}>
                    <defs>
                        <marker id="flow-arrow" viewBox="0 0 8 8" refX="2" refY="4" markerWidth="4" markerHeight="4" orient="auto">
                            <path d="M0,0 L8,4 L0,8 z" fill="var(--terras-status-gray)" />
                        </marker>
                    </defs>
                    {paths.map((p, i) => (
                        <path key={i} d={p.d} fill="none" stroke="var(--terras-status-gray)" strokeOpacity={0.7}
                            strokeWidth={p.w} strokeDasharray={p.dashed ? '4 4' : undefined} markerEnd="url(#flow-arrow)" />
                    ))}
                </svg>
                {flow.orders && bookend(ORDERS, '/sales-orders', t('sales_orders'), flow.orders.late ? 'red' : 'blue', at(1, shape!.ordersRow), <>
                    <b>{flow.orders.open}</b> {t('open_orders').toLowerCase()}<br />
                    {flow.orders.late > 0 && <><b>{flow.orders.late}</b> {t('late_orders').toLowerCase()} · </>}
                    <b>{flow.orders.ready}</b> {t('ready_to_ship').toLowerCase()}
                </>)}
                {shape!.cols.map((col, i) => col.map(s => card(s, at(i + off, shape!.row.get(s.id)!))))}
                {flow.dispatch && bookend(DISPATCH, '/dispatch', t('flow_dispatch'), 'blue', at(shape!.cols.length + off, shape!.dispatchRow), <>
                    <b>{flow.dispatch.packing_open}</b> {t('flow_packing_open')}<br />
                    <b>{flow.dispatch.shipments_staged}</b> {t('flow_shipments_staged')}
                </>)}
            </div>
            {shape!.tray.length > 0 && (
                <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 11, opacity: 0.75, margin: '0 0 6px 4px' }}>{t('flow_unlinked')}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 14, padding: '0 4px' }}>{shape!.tray.map(s => card(s))}</div>
                </div>
            )}
        </div>
    );
}
