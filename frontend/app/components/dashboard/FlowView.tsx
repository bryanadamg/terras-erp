'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import dagre from '@dagrejs/dagre';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useUser } from '../../context/UserContext';
import { API_BASE } from '../shared/apiBase';
import ModalWrapper from '../shared/ModalWrapper';
import { lvTh, lvThead, lvTd, lvRow, LV_XP_FONT, TableEmpty } from '../shared/listViewTheme';
import { CodeChip, StatusCountPill, TableSkeleton, XPEmptyState } from '../shared/xpTheme';
import { TintCard } from '../shared/RequestDetailPanel';
import { SkeletonBar } from '@bryanadamg/terras-ui/components/Skeleton';
import { centerTypeRank, isLoomType } from '../shared/workCenterTree';

/**
 * The mill as stations joined by the routes its BOMs follow — the landing view
 * every role shares. Each card says just enough to decide whether to go in;
 * clicking it opens that station's own page (monitor or work queue), which stays
 * the place for detail. Shape: GET /dashboard/flow.
 *
 * Layout is dagre's layered (Sugiyama) layout, left to right: it orders each
 * layer to cut crossings and routes a link that skips a layer around the cards
 * in between. The page is fitted rather than scrolled: card width is chosen so
 * the layers share the pane's width, and the gap between cards in a layer is
 * widened until the layout fills the pane's height. Sales orders and dispatch
 * are the flow's two ends, shown as a strip above it rather than as two more
 * layers the width can't afford.
 */

type Station = {
    id: string; code: string; name: string; center_type: string;
    machines: { id: string; running: boolean }[];
    counts?: Record<string, number>;
    late?: number;
};
type Flow = {
    stations: Station[];
    links: Edge[];
    orders: { open: number; late: number; ready: number } | null;
    dispatch: { packing_open: number; shipments_staged: number } | null;
};
/** `weight`: BOM lines that make the route. `orders`: open orders taking it now. */
type Edge = { from: string; to: string; weight: number; orders: number };
type Pt = { x: number; y: number };
type Placed = { boxes: Map<string, { x: number; y: number }>; paths: { d: string; w: number; head: string; from: string; to: string; orders: number; badge: Pt | null }[]; height: number; width: number; room: number };

// Same order as the Work Queue's verdict chips.
const VERDICTS = ['RUNNING', 'STAGED', 'READY', 'PARTIAL', 'WAITING_UPSTREAM', 'SHORT', 'NO_MATERIALS', 'NOT_RELEASED'];
// TintCard's body has no side padding of its own; the chips need room off the edge.
const BODY: React.CSSProperties = { padding: '8px 10px 10px' };
const LINK = 'var(--terras-status-gray)';
const LINK_IDLE = 'color-mix(in srgb, var(--terras-status-gray) 35%, var(--terras-table-bg, #fff))';
const LINK_HOT = 'var(--terras-status-blue)';
const LAYER_GAP = 48, NODE_GAP = 22, MAX_NODE_GAP = 120, PAD = 16, GAP = 12;
const MIN_CARD = 140, MAX_CARD = 300;

/** This station's slice of the Work Queue: the type picks the tab, the id the station. */
const queueHref = (s: Station, filter = '') =>
    `/work-queue?center_type=${encodeURIComponent((s.center_type || '').toUpperCase())}&station=${s.id}${filter}`;

/** Station → the page its people already live on. */
function hrefOf(s: Station): string {
    const ct = (s.center_type || '').toUpperCase();
    if (isLoomType(ct)) return '/weaving-monitor';
    if (ct === 'DYEING' || ct === 'CELUP') return '/dyeing-monitor';
    // ponytail: packing is a GENERAL type with no center_type of its own; matched by name.
    if (/pack/i.test(s.name)) return '/packing';
    return queueHref(s);
}

function toneOf(s: Station): 'red' | 'amber' | 'green' | 'gray' {
    const c = s.counts || {};
    const running = s.machines.filter(m => m.running).length;
    if (c.SHORT) return 'red';
    // Work could start and a machine stands idle: the one thing worth a click.
    if (((c.READY || 0) + (c.STAGED || 0)) > 0 && running < s.machines.length) return 'amber';
    return running ? 'green' : 'gray';
}

/** The graph dagre lays out: stations on a route and their links; the rest go to a tray. */
function graphOf(flow: Flow) {
    const linked = new Set(flow.links.flatMap(l => [l.from, l.to]));
    const nodes = flow.stations.filter(s => linked.has(s.id))
        .sort((a, b) => centerTypeRank(a.center_type) - centerTypeRank(b.center_type) || a.name.localeCompare(b.name))
        .map(s => s.id);
    const edges: Edge[] = flow.links;
    const tray = flow.stations.filter(s => !linked.has(s.id))
        .sort((a, b) => centerTypeRank(a.center_type) - centerTypeRank(b.center_type) || a.name.localeCompare(b.name));
    return { nodes, edges, tray };
}

function runDagre(nodes: string[], edges: Edge[], size: (id: string) => { width: number; height: number }, nodesep = NODE_GAP) {
    const g = new dagre.graphlib.Graph();
    // Stations can feed each other (dyed yarn to the loom, greige back to dyeing), and one
    // link of such a loop must run right to left: 'greedy' picks the lightest by weight.
    g.setGraph({ rankdir: 'LR', acyclicer: 'greedy', ranksep: LAYER_GAP, nodesep, edgesep: 12, marginx: 0, marginy: 0 });
    g.setDefaultEdgeLabel(() => ({}));
    nodes.forEach(id => g.setNode(id, size(id)));
    // A heavier route pulls harder to stay short and straight — the main line reads as a line.
    edges.forEach(e => g.setEdge(e.from, e.to, { weight: e.weight }));
    dagre.layout(g);
    return g;
}

/**
 * Right-angled links: each hop runs out horizontally, turns down/up in its own
 * vertical lane inside the gap, and runs in horizontally, with rounded corners.
 * Lanes are spread across each gap so two links never share a vertical run —
 * a shared run is what makes right angles unreadable. A route may run either way;
 * `pitch` (card + gap) tells which gap a hop is in, so both ways share its lanes.
 */
function orthogonalPaths(routes: Pt[][], pitch: number): { d: string; pts: Pt[] }[] {
    const segs = routes.flatMap((pts, r) => pts.slice(1).map((q, i) => ({ r, p: pts[i], q, lane: 0 })));
    const gaps = new Map<number, typeof segs>();
    for (const sg of segs) {
        if (Math.abs(sg.q.y - sg.p.y) < 1) continue;
        const gap = Math.floor((sg.p.x + sg.q.x) / 2 / pitch);
        gaps.set(gap, [...(gaps.get(gap) ?? []), sg]);
    }
    for (const list of gaps.values()) {
        list.sort((a, b) => (a.p.y + a.q.y) - (b.p.y + b.q.y));
        const lo = Math.min(...list.map(sg => Math.min(sg.p.x, sg.q.x))), hi = Math.min(...list.map(sg => Math.max(sg.p.x, sg.q.x)));
        // A return link's head sits at the gap's left edge: only that link has to turn clear of it.
        list.forEach((sg, i) => { sg.lane = Math.max(lo + (hi - lo) * (i + 1) / (list.length + 1), Math.min(sg.p.x, sg.q.x) + 4); });
    }
    return routes.map((pts, r) => ({
        // The corners it turns at, for placing its count.
        pts: segs.filter(sg => sg.r === r).flatMap(({ p, q, lane }) => Math.abs(q.y - p.y) < 1 ? [p, q] : [p, { x: lane, y: p.y }, { x: lane, y: q.y }, q]),
        d: segs.filter(sg => sg.r === r).reduce((d, { p, q, lane }) => {
        if (Math.abs(q.y - p.y) < 1) return `${d} L${q.x},${q.y}`;
        const dx = Math.sign(q.x - p.x), dy = Math.sign(q.y - p.y);
        const c = Math.min(6, Math.abs(q.y - p.y) / 2, Math.abs(lane - p.x), Math.abs(q.x - lane));
        return `${d} L${lane - dx * c},${p.y} Q${lane},${p.y} ${lane},${p.y + dy * c} L${lane},${q.y - dy * c} Q${lane},${q.y} ${lane + dx * c},${q.y} L${q.x},${q.y}`;
        }, `M${pts[0].x},${pts[0].y}`),
    }));
}

/** Where each link's count sits: the middle of its longest run, moved along if another count is there. */
function badgeSpots(lines: (Pt[] | null)[]): (Pt | null)[] {
    const taken: Pt[] = [];
    return lines.map(pts => {
        if (!pts) return null;
        const runs = pts.slice(1).map((q, i) => ({ p: pts[i], q, len: Math.hypot(q.x - pts[i].x, q.y - pts[i].y) })).sort((a, b) => b.len - a.len);
        const spots = runs.flatMap(({ p, q }) => [0.5, 0.3, 0.7].map(k => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k })));
        const spot = spots.find(s => taken.every(o => Math.abs(o.x - s.x) > 22 || Math.abs(o.y - s.y) > 16)) ?? spots[0];
        taken.push(spot);
        return spot;
    });
}

// Cards per layer for the loading canvas — a typical mill's left-to-right
// shape (yarn → warping → beaming → weaving → dyeing → finishing), fixed so
// nothing reshuffles between the server render and hydration.
const SKEL_LAYERS = [1, 2, 2, 3, 2, 1];

/** The flow's own shape while it loads: the orders/dispatch strip, then layers of station cards on the dotted canvas. */
function FlowSkeleton({ rootRef, height }: { rootRef: React.RefObject<HTMLDivElement | null>; height: number }) {
    const skelCard = (w: number) => (
        <TintCard tone="gray" bodyStyle={BODY} title={<SkeletonBar width={w} height={9} />} right={<SkeletonBar width={28} height={9} />}>
            <div style={{ display: 'flex', gap: 4 }}><SkeletonBar width={44} height={14} /><SkeletonBar width={36} height={14} /></div>
        </TintCard>
    );
    const bookend = <div style={{ width: 260 }}><TintCard tone="gray" title={<SkeletonBar width={90} height={9} />} bodyStyle={{ padding: '6px 10px' }}><SkeletonBar width="80%" height={9} /></TintCard></div>;
    return (
        <div ref={rootRef} style={{ padding: 12 }} aria-busy="true">
            <div style={{ display: 'flex', alignItems: 'stretch', gap: GAP, marginBottom: GAP }}>
                {bookend}
                <div style={{ flex: 1, alignSelf: 'center', borderTop: '2px dashed var(--terras-status-gray)', opacity: 0.4 }} />
                {bookend}
            </div>
            <div style={{
                padding: PAD, boxSizing: 'content-box', height,
                display: 'flex', alignItems: 'center', justifyContent: 'center', gap: LAYER_GAP,
                backgroundImage: 'radial-gradient(color-mix(in srgb, currentColor 18%, transparent) 1px, transparent 1px)',
                backgroundSize: '14px 14px',
            }}>
                {SKEL_LAYERS.map((n, l) => (
                    <div key={l} style={{ flex: `0 1 ${MAX_CARD}px`, minWidth: 0, display: 'flex', flexDirection: 'column', gap: NODE_GAP * 2 }}>
                        {Array.from({ length: n }, (_, i) => <div key={i}>{skelCard(60 + ((l * 3 + i * 5) % 4) * 14)}</div>)}
                    </div>
                ))}
            </div>
        </div>
    );
}

type RouteLine = { item_code: string; item_name: string; bom_code: string; product_code: string; product_name: string };

/** What an arrow stands for: the BOM lines that send a component from one station to the other. */
function RouteWindow({ link, from, to, onClose }: { link: Edge; from: string; to: string; onClose: () => void }) {
    const { authFetch } = useData();
    const { hasPermission } = useUser();
    const { t } = useLanguage();
    const router = useRouter();
    const [lines, setLines] = useState<RouteLine[] | 'error' | null>(null);
    useEffect(() => {
        let live = true;
        authFetch(`${API_BASE}/dashboard/flow/link?src=${link.from}&dst=${link.to}`)
            .then(async (res: Response) => { const body = res.ok ? (await res.json()).lines : 'error'; if (live) setLines(body); })
            .catch(() => { if (live) setLines('error'); });
        return () => { live = false; };
    }, [authFetch, link.from, link.to]);
    const canOpen = hasPermission('bom.view');
    const pair = (code: string, name: string) => <><strong>{code}</strong>{name !== code && <span style={{ color: '#666', marginLeft: 6 }}>{name}</span>}</>;
    return (
        <ModalWrapper isOpen modeless size="lg" onClose={onClose} title={`${from} → ${to}`}>
            <div style={{ fontFamily: LV_XP_FONT, fontSize: 11, marginBottom: 8 }}>
                <b>{link.weight}</b> {t('flow_route_lines')} · <b>{link.orders}</b> {t('flow_route_orders')}
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: LV_XP_FONT, fontSize: 11, background: '#ffffff' }}>
                <thead style={lvThead()}>
                    <tr>
                        <th style={lvTh()}>{t('flow_route_component')}</th>
                        <th style={lvTh()}>{t('flow_route_bom')}</th>
                        <th style={lvTh()}>{t('flow_route_product')}</th>
                    </tr>
                </thead>
                <tbody>
                    {lines === null && <TableSkeleton rows={Math.min(link.weight, 8)} cols={3} />}
                    {(lines === 'error' || lines?.length === 0) && <TableEmpty colSpan={3} message={t(lines === 'error' ? 'flow_route_error' : 'flow_route_none')} tdStyle={lvTd()} />}
                    {Array.isArray(lines) && lines.map((l, i) => (
                        <tr key={i} style={lvRow(i)}>
                            <td style={lvTd()}>{pair(l.item_code, l.item_name)}</td>
                            <td style={lvTd()}>
                                <CodeChip code={l.bom_code} link={canOpen}
                                    onClick={canOpen ? () => router.push(`/bom?bom=${encodeURIComponent(l.bom_code)}`) : undefined} />
                            </td>
                            <td style={lvTd()}>{pair(l.product_code, l.product_name)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </ModalWrapper>
    );
}

export default function FlowView() {
    const { authFetch, subscribeLiveEvents } = useData();
    const { currentUser } = useUser();
    const { t } = useLanguage();
    const [flow, setFlow] = useState<Flow | null>(null);
    const [pane, setPane] = useState({ w: 0, h: 0 });
    const [placed, setPlaced] = useState<Placed | null>(null);
    const [measured, setMeasured] = useState(0);
    // The card or link under the pointer (or keyboard focus): its links light up, the rest fade.
    const [hot, setHot] = useState<string | null>(null);
    // The link whose BOM lines are open.
    const [picked, setPicked] = useState<string | null>(null);
    const rootRef = useRef<HTMLDivElement>(null);
    const trayRef = useRef<HTMLDivElement>(null);
    const stripRef = useRef<HTMLDivElement>(null);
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

    // The pane is the scroll area the view sits in: its size is what we fit to.
    useEffect(() => {
        const el = rootRef.current?.parentElement;
        if (!el) return;
        const ro = new ResizeObserver(() => setPane({ w: el.clientWidth, h: el.clientHeight }));
        ro.observe(el);
        return () => ro.disconnect();
    }, [flow]);

    const graph = useMemo(() => flow && graphOf(flow), [flow]);
    // How many layers dagre makes, from a sizeless pass — decides the card width.
    const layers = useMemo(() => {
        if (!graph || !graph.nodes.length) return 1;
        const g = runDagre(graph.nodes, graph.edges, () => ({ width: 1, height: 1 }));
        return new Set(graph.nodes.map(id => Math.round(g.node(id).x))).size;
    }, [graph]);
    const cardW = Math.max(MIN_CARD, Math.min(MAX_CARD, Math.floor((pane.w - 2 * PAD - 24 - (layers - 1) * LAYER_GAP) / layers)));

    // Measure the cards at that width, then find the widest in-layer gap whose
    // layout still fits the pane's height (dagre is a few ms at this size).
    useLayoutEffect(() => {
        if (!graph || !pane.w) return;
        const size = (id: string) => ({ width: cardW, height: cardRefs.current.get(id)?.offsetHeight || 60 });
        const outside = (stripRef.current?.offsetHeight ?? 0) + (trayRef.current?.offsetHeight ?? 0) + 2 * GAP;
        const room = pane.h - 24 - 2 * PAD - outside;
        let g = runDagre(graph.nodes, graph.edges, size);
        for (let lo = NODE_GAP, hi = MAX_NODE_GAP, i = 0; i < 6; i++) {
            const mid = (lo + hi) / 2, h = runDagre(graph.nodes, graph.edges, size, mid);
            if ((h.graph().height ?? 0) <= room) { g = h; lo = mid; } else hi = mid;
        }
        const maxOrders = Math.max(1, ...graph.edges.map(e => e.orders));
        const boxes = new Map(graph.nodes.map(id => {
            const n = g.node(id);
            return [id, { x: n.x - n.width! / 2, y: n.y - n.height! / 2 }] as const;
        }));
        // Each link gets its own port on the side of the card that faces its other
        // end, ordered by where that end sits, so links fan out instead of piling
        // onto one point and crossing at the card.
        const port = (id: string, e: Edge) => {
            const n = g.node(id);
            const other = (x: Edge) => g.node(x.from === id ? x.to : x.from);
            const mine = graph.edges.filter(x => (x.from === id || x.to === id) && (other(x).x > n.x) === (other(e).x > n.x))
                .sort((a, b) => other(a).y - other(b).y);
            const span = Math.min(n.height! * 0.6, 14 * (mine.length - 1));
            const i = mine.indexOf(e);
            return n.y - span / 2 + (mine.length > 1 ? span * i / (mine.length - 1) : 0);
        };
        const layerXs = [...new Set(graph.nodes.map(id => g.node(id).x))];
        const widths = graph.edges.map(e => e.orders ? 2 + 3 * Math.log(e.orders) / Math.log(maxOrders + 1) : 1.5);
        // The head grows with its line, and the line stops where the head starts,
        // so a thick line never pokes through its own tip.
        const headOf = (w: number) => ({ len: 6 + 1.6 * w, half: 3 + 1.2 * w });
        const routes = graph.edges.map((e, i) => {
            const a = g.node(e.from), b = g.node(e.to);
            // 1 runs rightwards; -1 is a loop's return link, leaving the left side for the target's right.
            const dir = Math.sign(b.x - a.x);
            const start = a.x + dir * a.width! / 2, end = b.x - dir * b.width! / 2;
            // A link that skips a layer keeps dagre's bend points in that layer: dagre
            // reserved a free slot there, so the link runs straight across the layer
            // through it and only turns in the gaps, never behind a card.
            const bends = (g.edge(e.from, e.to).points || []).slice(1, -1)
                .filter(p => layerXs.some(x => Math.abs(x - p.x) < 2) && (p.x - start) * dir > 0 && (end - p.x) * dir > 0)
                .flatMap(p => [{ x: p.x - dir * cardW / 2, y: p.y }, { x: p.x + dir * cardW / 2, y: p.y }]);
            const y1 = port(e.from, e);
            let y2 = port(e.to, e);
            // Nearly level: arrive at the height it left, if that still lands on the
            // card — a few-pixel step would draw as a wiggle, not a turn.
            if (!bends.length && Math.abs(y2 - y1) < 12 && y1 > b.y - b.height! / 2 + 8 && y1 < b.y + b.height! / 2 - 8) y2 = y1;
            return [{ x: start, y: y1 }, ...bends, { x: end - dir * headOf(widths[i]).len, y: y2 }];
        });
        const lines = orthogonalPaths(routes, cardW + LAYER_GAP);
        const badges = badgeSpots(lines.map((l, i) => graph.edges[i].orders ? l.pts : null));
        const paths = lines.map(({ d }, i) => {
            const end = routes[i][routes[i].length - 1], { len, half } = headOf(widths[i]);
            const dir = Math.sign(end.x - routes[i][0].x);
            return { d, w: widths[i], head: `${end.x - dir},${end.y - half} ${end.x + dir * len},${end.y} ${end.x - dir},${end.y + half}`, from: graph.edges[i].from, to: graph.edges[i].to, orders: graph.edges[i].orders, badge: badges[i] };
        });
        setPlaced({ boxes, paths, height: g.graph().height ?? 0, width: g.graph().width ?? 0, room });
    }, [graph, cardW, pane, measured]);

    // Card heights change when counts do; re-measure on that too.
    useEffect(() => {
        const ro = new ResizeObserver(() => setMeasured(n => n + 1));
        cardRefs.current.forEach(c => ro.observe(c));
        return () => ro.disconnect();
    }, [graph, cardW]);

    // Strip (~56px) + its gap, as the real canvas reserves before fitting the pane.
    if (!flow) return <FlowSkeleton rootRef={rootRef} height={Math.max(320, pane.h - 24 - 2 * PAD - 56 - GAP)} />;
    if (!flow.stations.length) return <div style={{ padding: 16 }}><XPEmptyState icon="bi-diagram-3" message={t('flow_empty')} /></div>;

    const mine = currentUser?.role?.allowed_work_center_types || [];
    const ref = (id: string) => (el: HTMLElement | null) => { if (el) cardRefs.current.set(id, el); else cardRefs.current.delete(id); };
    // Unplaced cards render hidden at the origin so they can be measured first.
    const spot = (id: string): React.CSSProperties => {
        const b = placed?.boxes.get(id);
        return { position: 'absolute', left: b?.x ?? 0, top: b?.y ?? 0, width: cardW, visibility: b ? 'visible' : 'hidden' };
    };
    const linkStyle: React.CSSProperties = { display: 'block', zIndex: 1, textDecoration: 'none', color: 'inherit', borderRadius: 6 };
    const card = (s: Station, style: React.CSSProperties) => {
        const running = s.machines.filter(m => m.running).length;
        const c = s.counts || {};
        const you = mine.includes(s.center_type);
        const pillLink = (pill: React.ReactNode, filter: string, hint = t('flow_open_orders')) => (
            <Link key={filter} href={queueHref(s, filter)} title={hint} className="flow-pill" style={{ position: 'relative', zIndex: 2, display: 'inline-flex', borderRadius: 3, textDecoration: 'none' }}>{pill}</Link>
        );
        return (
            <div key={s.id} ref={ref(s.id)} className="tile-hover"
                onMouseEnter={() => setHot(s.id)} onMouseLeave={() => setHot(null)} onFocus={() => setHot(s.id)} onBlur={() => setHot(null)}
                style={{ ...linkStyle, ...style, outline: you ? '2px solid var(--terras-status-blue)' : undefined, outlineOffset: 2 }}>
                {/* The whole card is this link, laid under the pills: each pill is a link of its own. */}
                <Link href={hrefOf(s)} title={t('flow_open_station')} aria-label={s.name} style={{ position: 'absolute', inset: 0, zIndex: 1, borderRadius: 6 }} />
                <TintCard tone={toneOf(s)} bodyStyle={BODY} title={<>{s.name}{you && <> · {t('flow_you')}</>}</>}
                    right={<span style={{ fontSize: 11, whiteSpace: 'nowrap', color: `var(--terras-chip-${toneOf(s)}-text)` }}><i className="bi bi-gear-fill" aria-hidden="true" /> {running}/{s.machines.length}</span>}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {!!s.late && pillLink(<StatusCountPill solid status="LATE" label={t('flow_late')} count={s.late} />, '&overdue=1', t('flow_late_hint'))}
                        {VERDICTS.filter(v => c[v]).map(v => pillLink(<StatusCountPill status={v} count={c[v]} />, `&verdict=${v}`))}
                        {!VERDICTS.some(v => c[v]) && <span style={{ fontSize: 11, opacity: 0.7 }}>{t('flow_no_open_work')}</span>}
                    </div>
                </TintCard>
            </div>
        );
    };
    const bookend = (href: string, icon: string, title: string, tone: 'red' | 'blue', lines: React.ReactNode) => (
        <Link href={href} className="tile-hover" style={{ ...linkStyle, minWidth: 0 }}>
            <TintCard tone={tone} title={<><i className={`bi ${icon}`} aria-hidden="true" /> {title}</>} bodyStyle={{ padding: '6px 10px' }}>
                <div style={{ fontSize: 11 }}>{lines}</div>
            </TintCard>
        </Link>
    );
    const byId = new Map(flow.stations.map(s => [s.id, s]));
    const keyOf = (l: { from: string; to: string }) => `${l.from}>${l.to}`;
    const isLit = (l: { from: string; to: string }) => hot != null && [l.from, l.to, keyOf(l)].includes(hot) || picked === keyOf(l);
    const pickedLink = flow.links.find(l => keyOf(l) === picked);

    return (
        <div ref={rootRef} style={{ padding: 12 }}>
            <div ref={stripRef} style={{ display: 'flex', alignItems: 'stretch', gap: GAP, marginBottom: GAP }}>
                {flow.orders && bookend('/sales-orders', 'bi-box-arrow-in-right', t('sales_orders'), flow.orders.late ? 'red' : 'blue', <>
                    <b>{flow.orders.open}</b> {t('open_orders').toLowerCase()}
                    {flow.orders.late > 0 && <> · <b>{flow.orders.late}</b> {t('late_orders').toLowerCase()}</>}
                    {' · '}<b>{flow.orders.ready}</b> {t('ready_to_ship').toLowerCase()}
                </>)}
                <div style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: GAP, fontSize: 11 }}>
                    <div style={{ flex: 1, borderTop: '2px dashed var(--terras-status-gray)', opacity: 0.4 }} />
                    {graph!.edges.length > 0 && <span style={{ opacity: 0.75, minWidth: 0 }}>{t('flow_legend')}</span>}
                    <div style={{ flex: 1, borderTop: '2px dashed var(--terras-status-gray)', opacity: 0.4 }} />
                </div>
                {flow.dispatch && bookend('/dispatch', 'bi-truck', t('flow_dispatch'), 'blue', <>
                    <b>{flow.dispatch.packing_open}</b> {t('flow_packing_open')} · <b>{flow.dispatch.shipments_staged}</b> {t('flow_shipments_staged')}
                </>)}
            </div>
            <div style={{
                position: 'relative', padding: PAD, boxSizing: 'content-box', height: Math.max(placed?.height ?? 320, placed?.room ?? 0),
                display: 'flex', alignItems: 'center',
                backgroundImage: 'radial-gradient(color-mix(in srgb, currentColor 18%, transparent) 1px, transparent 1px)',
                backgroundSize: '14px 14px',
            }}>
                <div style={{ position: 'relative', height: placed?.height ?? '100%', width: placed?.width || '100%', margin: '0 auto' }}>
                    <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', overflow: 'visible' }}>
                        {/* Opaque, not faded: a translucent line darkens wherever it overlaps its own head or another line. */}
                        {placed && [...placed.paths]
                            // Lit links last, then live ones, so they draw over the idle ones they cross.
                            .map((p, i) => ({ ...p, i, lit: isLit(p) }))
                            .sort((a, b) => Number(a.lit) - Number(b.lit) || a.orders - b.orders)
                            .map(p => (
                            <g key={p.i} fill={p.lit ? LINK_HOT : p.orders ? LINK : LINK_IDLE} stroke={p.lit ? LINK_HOT : p.orders ? LINK : LINK_IDLE}
                                opacity={hot != null && !p.lit ? 0.3 : 1} style={{ transition: 'opacity 120ms ease-out' }}>
                                <path d={p.d} fill="none" strokeWidth={p.w} strokeLinejoin="round" />
                                <polygon points={p.head} strokeWidth={1} strokeLinejoin="round" />
                            </g>
                        ))}
                        {/* Counts after every line, so no line runs through a number. */}
                        {placed?.paths.map(({ badge, orders, ...l }, i) => badge && (
                            <g key={`n${i}`} opacity={hot != null && !isLit(l) ? 0.3 : 1} style={{ transition: 'opacity 120ms ease-out' }}>
                                <rect x={badge.x - 5 - 3.5 * String(orders).length} y={badge.y - 8} width={10 + 7 * String(orders).length} height={16} rx={8}
                                    fill="var(--terras-table-bg, #fff)" stroke={isLit(l) ? LINK_HOT : LINK} />
                                <text x={badge.x} y={badge.y} textAnchor="middle" dominantBaseline="central" fontSize={10} fontWeight={700} fill="var(--terras-win-text, #000)">{orders}</text>
                            </g>
                        ))}
                        {/* What the pointer and keyboard reach: a wider, unseen line over each link and its count. */}
                        {placed?.paths.map((p, i) => {
                            const open = () => setPicked(keyOf(p));
                            return (
                                <g key={`h${i}`} role="button" tabIndex={0} pointerEvents="all" style={{ cursor: 'pointer', outline: 'none' }}
                                    aria-label={`${byId.get(p.from)?.name} → ${byId.get(p.to)?.name}`}
                                    onClick={open} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } }}
                                    onMouseEnter={() => setHot(keyOf(p))} onMouseLeave={() => setHot(null)} onFocus={() => setHot(keyOf(p))} onBlur={() => setHot(null)}>
                                    <title>{t('flow_route_hint')}</title>
                                    <path d={p.d} fill="none" stroke="transparent" strokeWidth={10} pointerEvents="stroke" />
                                    <polygon points={p.head} fill="transparent" />
                                    {p.badge && <circle cx={p.badge.x} cy={p.badge.y} r={11} fill="transparent" />}
                                </g>
                            );
                        })}
                    </svg>
                    {graph!.nodes.map(id => card(byId.get(id)!, spot(id)))}
                </div>
            </div>
            {pickedLink && (
                <RouteWindow key={picked} link={pickedLink} onClose={() => setPicked(null)}
                    from={byId.get(pickedLink.from)?.name ?? ''} to={byId.get(pickedLink.to)?.name ?? ''} />
            )}
            {graph!.tray.length > 0 && (
                <div ref={trayRef} style={{ marginTop: GAP }}>
                    <div style={{ fontSize: 11, opacity: 0.75, margin: '0 0 6px 4px' }}>{t('flow_unlinked')}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 14, padding: '0 4px' }}>
                        {graph!.tray.map(s => card(s, { position: 'relative' }))}
                    </div>
                </div>
            )}
        </div>
    );
}
