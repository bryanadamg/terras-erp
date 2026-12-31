'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useUser } from '../../context/UserContext';
import { useTimezone } from '../../context/TimezoneContext';
import { usePaginatedFetch } from '../../context/usePaginatedList';
import { ShellWindow, SearchField } from '../shared/shellTheme';
import ExportExcelButton from '../shared/ExportExcelButton';
import { ALL_TYPES_TAB, centerTypeTabs } from '../shared/workCenterTree';
import { Tabs } from '../shared/Tabs';
import { FilterChipBar } from '@bryanadamg/terras-ui/components/FilterChipBar';
import ModalWrapper from '../shared/ModalWrapper';
import { toolbar as xpToolbar } from '@bryanadamg/terras-ui/styles';
import { lvTh, lvThead, lvTd, lvRow, lvSubTable, lvSubTh, lvSubTd, lvSubRow, TableEmpty, LV_XP_FONT, ExpanderCell, ResizableTable } from '../shared/listViewTheme';
import { EXPANDER_COL_W as LV_EXPANDER_COL_W, SortableTh } from '@bryanadamg/terras-ui/components/Table';
import { StatusChip, StatusCountPill, XPStatusBar, XPEmptyState, TableSkeleton, CodeChip, statusColor, WorkCenterChip, ToggleChip } from '../shared/xpTheme';
import { ExpandedRowPanel, ExpandedRowPanelBody, rowStateBg, useServerSort } from '@bryanadamg/terras-ui/components/Table';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import VariantChips from '../shared/VariantChips';
import AttributeValueChips from '../shared/attributeChips';
import { LotChip, LotChipRow } from '../shared/LotChips';
import Pager from '../shared/Pager';
import { fmtQtyCompact } from '../shared/format';
import { API_BASE } from '../shared/apiBase';
import ColumnsButton from '../shared/ColumnsButton';

/**
 * Work-center dispatch queue — the PIC's screen.
 *
 * One work-center type at a time, scheduled order, each row carrying a readiness
 * verdict computed server-side (services/work_queue_service.py). The numbers are
 * ALLOCATED, not raw on-hand: the "available" a row shows is what was left after
 * every higher-priority order took its share, so three colour variants drawing on
 * one greige pool can never all read READY.
 *
 * Deliberately read-only. Staging, mounting and logging stay on the Work Orders
 * page and the scanner — this view answers "what can I start next?", nothing else.
 */


const PAGE_SIZE = 50;

interface QueueMaterial {
    item_id: string;
    item_code: string | null;
    item_name: string | null;
    uom: string | null;
    attribute_value_ids: string[];
    size_label: string | null;
    required_qty: number;
    staged_qty: number;
    on_hand_qty: number;
    allocated_qty: number;
    shortfall_qty: number;
    is_beam: boolean;
    is_substrate: boolean;
    mounted_pcs: number;
    store_pcs: number;
    required_pcs: number;
    incoming_qty: number;
    incoming_mo_code: string | null;
    incoming_eta: string | null;
}

interface QueueLot {
    batch_id: string | null;
    batch_number: string | null;
    qty: number;
    location_name: string | null;
}

interface MaterialSummary {
    item_id: string;
    item_code: string | null;
    item_name: string | null;
    uom: string | null;
    on_hand_qty: number;
    required_total: number;
    allocated_total: number;
    staged_total: number;
    free_qty: number;
    shortfall_total: number;
    orders_total: number;
    orders_waiting: number;
    lot_count: number;
    lots: QueueLot[];
}

interface QueueRow {
    work_order_id: string | null;
    work_order_code: string | null;
    work_order_name: string | null;
    status: string;
    sequence: number | null;
    staging_status: string;
    is_released: boolean;
    release_hint_source: string;
    work_center_id: string | null;
    work_center_name: string | null;
    work_center_type: string | null;
    mo_id: string;
    mo_code: string | null;
    item_code: string | null;
    item_name: string | null;
    color_name: string | null;
    color_code: string | null;
    color_hex: string | null;
    combo_label: string | null;
    size_label: string | null;
    color_label: string | null;
    labdip_variant_code: string | null;
    qty: number;
    target_start_date: string | null;
    priority_date: string | null;
    date_source: string;
    is_overdue: boolean;
    verdict: string;
    verdict_detail: string | null;
    substrate_item_code: string | null;
    substrate_uom: string | null;
    substrate_is_beam: boolean;
    substrate_required_qty: number;
    substrate_available_qty: number;
    chemical_shortfall_count: number;
    materials: QueueMaterial[];
}

// Verdict pills, in three groups: what the PIC can start, what is blocked, and
// orders nobody has released yet. Each group is its own segmented bar so the
// eye finds "can start" without reading eight labels.
const VERDICT_GROUPS: { verdicts: string[]; tone: 'blue' | 'amber' }[] = [
    { verdicts: ['RUNNING', 'STAGED', 'READY'], tone: 'blue' },
    { verdicts: ['PARTIAL', 'WAITING_UPSTREAM', 'SHORT', 'NO_MATERIALS'], tone: 'amber' },
    { verdicts: ['NOT_RELEASED'], tone: 'amber' },
];

const VERDICT_HELP: Record<string, string> = {
    RUNNING: 'Already started on the floor.',
    STAGED: 'Material is physically on the line — start any time.',
    READY: 'Enough free stock is reserved for this order. Stage it and go.',
    PARTIAL: 'Some material is available, not all of it.',
    WAITING_UPSTREAM: 'Material is on a production order that has not finished yet.',
    SHORT: 'No free stock and nothing incoming.',
    NO_MATERIALS: 'No BOM materials resolved for this step.',
    NOT_RELEASED: 'The order exists but no work order has been created, so nobody on the floor can start it. Create the work order to release it.',
};

// How an unreleased row's work centre was decided. "routing" is read from the BOM;
// the others are inferences and are labelled as such on the row.
const HINT_LABEL: Record<string, string> = {
    routing: 'from BOM routing',
    bom: 'from BOM work centre',
    colour: 'inferred from assigned colour',
    beam: 'inferred from beam output',
    unknown: 'work centre unknown',
};

const num = fmtQtyCompact;
// Zero shown as a dash, so the few real figures in a column of 0.0s stand out.
const dash = (v: number) => (v > 1e-6 ? num(v) : '—');

// The gating (non-beam) material's Free pool: what was free when this row's turn
// came. Beam rows already count the beam store in Have, so they have none here.
const substrateMat = (r: QueueRow) =>
    r.substrate_is_beam ? undefined : (r.materials || []).find(x => x.is_substrate && !x.is_beam);
const substrateFree = (r: QueueRow): number | null => substrateMat(r)?.on_hand_qty ?? null;
// Only worth showing beside Have when the pool holds more than the row claimed.
const freeBeyondHave = (r: QueueRow): number | null => {
    const m = substrateMat(r);
    return m && m.on_hand_qty - m.allocated_qty > 1e-6 ? m.on_hand_qty : null;
};
// The unit is declared once per row, on its leading qty — Item.uom is per item, so
// every other figure on the same row reads in it. Repeating it six times is noise.
const withUom = (v: number, uom: string | null | undefined) => (
    <>
        {num(v)}
        {uom ? <span style={{ color: '#888', marginLeft: 3, fontSize: 9}}>{uom}</span> : null}
    </>
);

// Where the queue date came from. The PIC must be able to tell a real plan date
// from a stand-in — "created" means nobody scheduled the order and the row is
// sitting in order-entry (FIFO) position, which is a schedule only by courtesy.
const DATE_SOURCE_LABEL: Record<string, string> = {
    wo_start: 'WO start',
    wo_end: 'WO end',
    mo_start: 'MO start',
    mo_end: 'MO end',
    so_due: 'Customer due',
    created: 'not scheduled',
};

const ellipsis: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
// The CHIP has to do its own clipping, not the cell around it: CodeChip pops the
// full code out on hover only when its own span overflows, and a wrapper div that
// clips instead leaves the chip measuring as if it fit. A truncated code is no code.
const codeClip: React.CSSProperties = {
    display: 'block', minWidth: 0, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis',
};
// Badge face for the two codes that identify a row. `link` is CodeChip's only
// boxed face — see its header comment: codes are unboxed by default because a box
// reads as a control, and the blue tint is spent to say "this cell is a door".
// Nothing on this screen is a door (the queue is read-only by design; acting on a
// row happens on the Work Orders page and the scanner), so the pointer cursor is
// taken back off — the same borrowing PackingOrderView does for its lot badges.
const codeBadge: React.CSSProperties = { ...codeClip, display: 'inline-block' };
// Same badge with the affordance taken back off, for a viewer who lacks the
// destination's route permission: MainLayout would only show them AccessDenied, and
// a door that opens onto a wall is worse than no door.
const codeBadgeFlat: React.CSSProperties = { ...codeBadge, cursor: 'default' };

// Column widths for the work queue; order matches the <thead> cells exactly.
// Fixed on purpose, independent of row content — otherwise switching center-type /
// verdict filters (which change what each cell holds) reflows every column. Work
// Order runs to ~30 chars (PR-2026-08-00017-00001-L-WO-01); Have is wider than Need
// by the width of the sort arrow, which it picks up the first time it is sorted.
const WQ_COL_W: (number | string)[] = [
    LV_EXPANDER_COL_W, 26, 190, 220, 130, 110, 55, 170, 60, 72, 95, 150,
];

export default function WorkQueueView() {
    // Backend timestamps are naive UTC; formatCustom parses them as such and
    // renders in the user's display timezone. `new Date(iso)` read them as local.
    const { formatCustom: tzFmt } = useTimezone();
    const router = useRouter();
    // The badges are doors, so they are drawn as doors only where the viewer can
    // walk through: /work-orders and /manufacturing-orders are both gated in
    // ROUTE_PERMISSIONS, and the queue itself admits either permission alone.
    const { hasPermission } = useUser();
    const canOpenWO = hasPermission('work_order.view');
    const canOpenMO = hasPermission('manufacturing_order.view');
    // Opening a code must not also toggle the row's expander underneath it.
    const goTo = (href: string) => (e: React.MouseEvent) => { e.stopPropagation(); router.push(href); };
    const shortDate = (iso: string | null) =>
        iso ? tzFmt(iso, { day: '2-digit', month: 'short' }) : '—';
    // `attributes` is the wholesale master load every variant-chip surface reads;
    // it is already in DataContext, so resolving ids here costs no fetch.
    const { authFetch, workCenters, attributes, subscribeLiveEvents } = useData();
    const { t } = useLanguage();

    const [showMaterials, setShowMaterials] = useState(false);
    // The dashboard's flow canvas deep-links here: ?center_type= for the tab, ?station=
    // for the one station under it (several share a type), ?verdict= / ?overdue=1 for a pill.
    const searchParams = useSearchParams();
    const [centerType, setCenterType] = useState(() => (searchParams.get('center_type') || '').toUpperCase());
    const [stationId, setStationId] = useState(() => searchParams.get('station') || '');
    const [verdict, setVerdict] = useState(() => (searchParams.get('verdict') || '').toUpperCase());
    // Two sort affordances, one wire param. The chips own the two orderings that
    // have a single honest direction (date, readiness); the Have column header owns
    // the numeric one, where asc/desc are both meaningful. Whichever was touched
    // last wins, and the other is visibly cleared — a highlighted "By date" chip
    // above a column sorted by coverage would be a lie.
    const [chipSort, setChipSort] = useState<'date' | 'readiness'>('date');
    const { sort: colSort, setSort: setColSort, toggleSort } = useServerSort();
    const sort = colSort ? 'have' : chipSort;
    const sortDir = colSort?.dir === -1 ? 'desc' : 'asc';
    const [overdueOnly, setOverdueOnly] = useState(() => searchParams.get('overdue') === '1');
    const [undatedOnly, setUndatedOnly] = useState(false);
    const [expanded, setExpanded] = useState<string | null>(null);

    // Center-type tabs come from the work-center master, not a hardcoded list —
    // an install that renamed DYEING to CELUP still gets its own tab.
    const typeTabs = useMemo(() => [ALL_TYPES_TAB, ...centerTypeTabs(workCenters)], [workCenters]);

    // Page window, the debounced search box, the loading flag and the stale-response
    // race guard all come from the shared hook (context/usePaginatedList.ts). The queue
    // is computed server-side, but the wire contract is a plain `{items,total,page,size}`
    // list, so it retrofits directly; the per-queue extras (verdict counts, the material
    // panel, the overdue/undated/unreleased tallies) ride back in `meta`.
    const {
        rows, total, meta, loading, page, setPage,
        searchInput: search, setSearch: onSearch, refetch: fetchQueue, fetchAll,
    } = usePaginatedFetch<QueueRow>({
        endpoint: `${API_BASE}/work-queue`,
        authFetch,
        pageSize: PAGE_SIZE,
        params: {
            sort,
            sort_dir: sortDir,
            center_type: centerType,
            station_id: stationId,
            verdict,
            overdue_only: overdueOnly,
            undated_only: undatedOnly,
        },
    });

    const counts: Record<string, number> = meta.counts || {};
    const overdueCount: number = meta.overdue_count || 0;
    const undatedCount: number = meta.undated_count || 0;
    const unreleasedCount: number = meta.unreleased_count || 0;
    const materials: MaterialSummary[] = meta.materials || [];
    const shortMaterials = materials.filter(m => m.shortfall_total > 0).length;

    // The whole point of the screen is that the PIC never refreshes it: an upstream
    // completion lands greige, the event arrives, the verdicts re-render. One flush
    // usually carries BOTH kinds (a completion books stock), so the reload is
    // coalesced — otherwise every logged bag costs two full queue rebuilds.
    // `fetchQueue` is the hook's `refetch`: it re-runs the CURRENT page and filters,
    // which is what the old default-argument `fetchQueue()` call did, and being stable
    // it no longer re-subscribes on every filter change.
    const liveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => subscribeLiveEvents(['production', 'stock'], () => {
        if (liveTimer.current) clearTimeout(liveTimer.current);
        liveTimer.current = setTimeout(() => fetchQueue(), 150);
    }), [subscribeLiveEvents, fetchQueue]);
    useEffect(() => () => { if (liveTimer.current) clearTimeout(liveTimer.current); }, []);

    // No setPage(1) in any of these — the hook restarts at page 1 whenever a param
    // changes, which is also what keeps the two from drifting out of step.
    const onCenterType = (v: string) => {
        setCenterType(v === 'ALL' ? '' : v);
        setStationId('');
        setExpanded(null);
    };
    const onVerdict = (v: string) => setVerdict(v === verdict ? '' : v);
    const onChipSort = (v: string) => {
        setChipSort(v === 'readiness' ? 'readiness' : 'date');
        setColSort(null);
    };
    const onOverdueOnly = () => setOverdueOnly(v => !v);
    const onUndatedOnly = () => setUndatedOnly(v => !v);

    const startable = (counts.READY || 0) + (counts.STAGED || 0);
    const blocked = (counts.SHORT || 0) + (counts.WAITING_UPSTREAM || 0);

    const font = LV_XP_FONT;

    // Two rows, each aligned: search + the view tools (sort, columns, export) on top;
    // Material under the search box, then the filters (verdicts, overdue, no date).
    const toolbarRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
    const Toolbar = (
        <div style={xpToolbar({ display: 'flex', flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'stretch', gap: 6 })}>
            <div style={toolbarRow}>
                <SearchField value={search} onChange={onSearch}
                    placeholder="WO, order, item, variant..." width={220}
                />
                <span style={{ marginLeft: 'auto' }} />
                <FilterChipBar
                    ariaLabel="Sort"
                    options={[{ value: 'date', label: 'By date' }, { value: 'readiness', label: 'By readiness' }]}
                    value={colSort ? '' : chipSort}
                    onChange={onChipSort}
                />
                {/* The queue's own grid, so it rides on the work order export grant. */}
                <ColumnsButton table="work-queue" />
                <ExportExcelButton<QueueRow> grant="work_order.export" filename="work-queue" fetchRows={fetchAll} disabled={!total} columns={[
                    { label: 'Work Order', value: r => r.work_order_code },
                    { label: 'MO', value: r => r.mo_code },
                    { label: 'Item Code', value: r => r.item_code },
                    { label: 'Item Name', value: r => r.item_name },
                    { label: 'Combo', value: r => r.combo_label },
                    { label: 'Size', value: r => r.size_label },
                    { label: 'Color', value: r => [r.color_code, r.color_name].filter(Boolean).join(' ') || r.color_label || r.labdip_variant_code },
                    { label: 'Work Centre', value: r => r.work_center_name },
                    { label: 'Qty', value: r => r.qty },
                    { label: 'Gating Material', value: r => r.substrate_item_code },
                    { label: 'Need', value: r => r.substrate_required_qty },
                    { label: 'Have', value: r => r.substrate_available_qty },
                    { label: 'Free pool', value: r => substrateFree(r) },
                    { label: 'Unit', value: r => r.substrate_uom },
                    { label: 'Scheduled', value: r => r.priority_date || r.target_start_date },
                    { label: 'Overdue', value: r => (r.is_overdue ? 'Yes' : null) },
                    { label: 'Verdict', value: r => r.verdict },
                    { label: 'Detail', value: r => r.verdict_detail },
                ]} />
                <i className="bi bi-info-circle" style={{ color: '#666', fontSize: 12 }}
                    title="Orders ready to start at each work centre. Material is allocated in scheduled order, so two orders never claim the same stock." />
            </div>
            <div style={toolbarRow}>
                {stationId && (
                    <ToggleChip on onClick={() => setStationId('')} title={t('wq_station_clear')}>
                        {workCenters.find((w: any) => String(w.id) === stationId)?.name || t('wq_station')}
                        <i className="bi bi-x-lg" aria-hidden="true" style={{ marginLeft: 4, fontSize: 9 }} />
                    </ToggleChip>
                )}
                {materials.length > 0 && (
                    <ToggleChip on={showMaterials} onClick={() => setShowMaterials(v => !v)}
                        title="Stock behind this queue: on hand, claimed by orders, free and short, per gating material">
                        <i className="bi bi-box-seam" style={{ marginRight: 4 }} />
                        Material
                        {shortMaterials > 0 && (
                            <span style={{ color: showMaterials ? undefined : statusColor('SHORT'), fontWeight: 'bold', marginLeft: 4 }}>
                                {shortMaterials} short
                            </span>
                        )}
                    </ToggleChip>
                )}
                {VERDICT_GROUPS.map(g => {
                    const opts = g.verdicts.filter(v => counts[v]);
                    return opts.length > 0 && (
                        <FilterChipBar
                            key={g.verdicts[0]}
                            options={opts.map(v => ({
                                value: v, count: counts[v], tone: g.tone, title: VERDICT_HELP[v],
                                label: (
                                    <>
                                        <span style={{ color: statusColor(v), marginRight: 4 }}>●</span>
                                        {v.replace(/_/g, ' ')}
                                    </>
                                ),
                            }))}
                            value={verdict}
                            onChange={onVerdict}
                        />
                    );
                })}
                <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
                    {overdueCount > 0 && (
                        <ToggleChip on={overdueOnly} onClick={onOverdueOnly}
                            title="Only orders past their planned date and not yet started">
                            <span style={{ color: overdueOnly ? undefined : statusColor('SHORT'), fontWeight: 'bold' }}>
                                Overdue
                            </span>
                            <span style={{ opacity: 0.75, fontWeight: 'normal', marginLeft: 4 }}>{overdueCount}</span>
                        </ToggleChip>
                    )}
                    {/* Said out loud rather than implied: an undated row is queued by order
                        entry (FIFO), not by schedule. Click to list them so they get dates. */}
                    {undatedCount > 0 && (
                        <ToggleChip on={undatedOnly} onClick={onUndatedOnly}
                            title="No planned date — these rows are ordered by when the order was created, not by schedule. Set target dates on the work order or its MO to place them properly. Click to list them.">
                            <span style={{ color: undatedOnly ? undefined : '#7a4a00', fontWeight: 'bold' }}>No date</span>
                            <span style={{ opacity: 0.75, fontWeight: 'normal', marginLeft: 4 }}>{undatedCount}</span>
                        </ToggleChip>
                    )}
                </span>
            </div>
        </div>
    );

    // Stock-side answer to "which greige can I dye?", straight off the same
    // allocation walk as the list, so the two can never disagree. Collapsed by
    // default — the order list is the primary view; this is the backing evidence.
    // A floating window, not an inline band: it answers a different question
    // ("what are we short of?") and pushing the queue down to show it buried the list.
    const MaterialPanel = showMaterials && materials.length > 0 && (
        <ModalWrapper
            isOpen
            modeless
            size="xl"
            onClose={() => setShowMaterials(false)}
            title={`Material on hand · ${materials.length} gating item${materials.length === 1 ? '' : 's'} · ${shortMaterials} short`}
        >
                <div style={{ fontFamily: font, fontSize: 11, color: '#444', lineHeight: 1.5, marginBottom: 8 }}>
                    {t('wq_material_intro')}
                    <div style={{ marginTop: 4, color: '#666' }}>
                        {([['On hand', 'wq_mat_on_hand'], ['Staged', 'wq_mat_staged'], ['Claimed', 'wq_mat_claimed'],
                            ['Free', 'wq_mat_free'], ['Short', 'wq_mat_short'], ['Orders', 'wq_mat_orders']] as const)
                            .map(([col, key], i) => (
                                <React.Fragment key={key}>
                                    {i > 0 && ' · '}<strong>{col}</strong> {t(key)}
                                </React.Fragment>
                            ))}
                    </div>
                </div>
                <div style={{ background: '#ffffff' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: font, fontSize: 11}}>
                        <thead style={lvThead()}>
                            <tr>
                                <th style={lvTh()}>Material</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>On hand</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}
                                    title="Issued to a work order's input location. Counts material already consumed there, so it can exceed on-hand.">
                                    Staged</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>Claimed</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>Free</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>Short</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>Orders</th>
                                <th style={lvTh()}>Lots</th>
                            </tr>
                        </thead>
                        <tbody>
                            {materials.map((m, i) => (
                                <tr key={m.item_id} style={lvRow(i)}>
                                    <td style={lvTd()}>
                                        <strong>{m.item_code || '—'}</strong>
                                        <span style={{ color: '#666', marginLeft: 6 }}>{m.item_name}</span>
                                    </td>
                                    <td style={{ ...lvTd(), textAlign: 'right' }}>{m.on_hand_qty > 1e-6 ? withUom(m.on_hand_qty, m.uom) : '—'}</td>
                                    <td style={{ ...lvTd(), textAlign: 'right', color: '#666' }}>
                                        {dash(m.staged_total)}
                                    </td>
                                    <td style={{ ...lvTd(), textAlign: 'right' }}>{dash(m.allocated_total)}</td>
                                    <td style={{
                                        ...lvTd(), textAlign: 'right', fontWeight: 'bold',
                                        color: m.free_qty > 0 ? statusColor('READY') : '#888',
                                    }}>{dash(m.free_qty)}</td>
                                    <td style={{
                                        ...lvTd(), textAlign: 'right',
                                        color: m.shortfall_total > 0 ? statusColor('SHORT') : undefined,
                                        fontWeight: m.shortfall_total > 0 ? 'bold' : 'normal',
                                    }}>{m.shortfall_total > 0 ? num(m.shortfall_total) : '—'}</td>
                                    <td style={{ ...lvTd(), textAlign: 'right' }}>
                                        {m.orders_waiting > 0
                                            ? `${m.orders_waiting} / ${m.orders_total} waiting`
                                            : m.orders_total}
                                    </td>
                                    {/* Up to 12 lots per material. As bare nowrap spans they set the
                                        cell's min-content width, so one well-lotted greige stretched the
                                        whole panel off the right edge and every other column with it.
                                        LotChipRow wraps, so the column is bounded by the table again. */}
                                    <td style={{ ...lvTd(), whiteSpace: 'normal' }}>
                                        {m.lot_count === 0
                                            ? <span style={{ color: '#888' }}>not lotted</span>
                                            : (
                                                <LotChipRow>
                                                    {m.lots.map(l => (
                                                        <LotChip
                                                            key={(l.batch_id || '') + String(l.qty)}
                                                            mono
                                                            // Location only — the number and qty are already
                                                            // on the chip, so a title repeating them is a hover
                                                            // that tells the reader nothing.
                                                            title={l.location_name || undefined}
                                                        >
                                                            {l.batch_number} <strong>{num(l.qty)}</strong>
                                                        </LotChip>
                                                    ))}
                                                </LotChipRow>
                                            )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
        </ModalWrapper>
    );

    const renderMaterials = (r: QueueRow) => (
        <ExpandedRowPanel>
            <ExpandedRowPanelBody>
                <table style={lvSubTable()}>
                    <thead>
                        <tr>
                            <th style={lvSubTh()}>Material</th>
                            <th style={{ ...lvSubTh(), textAlign: 'right' }}>Required</th>
                            <th style={{ ...lvSubTh(), textAlign: 'right' }}>Staged</th>
                            <th style={{ ...lvSubTh(), textAlign: 'right' }}>Free pool</th>
                            <th style={{ ...lvSubTh(), textAlign: 'right' }}>Allocated</th>
                            <th style={{ ...lvSubTh(), textAlign: 'right' }}>Short</th>
                            <th style={lvSubTh()}>Incoming</th>
                        </tr>
                    </thead>
                    <tbody>
                        {r.materials.length === 0 && (
                            <TableEmpty
                                colSpan={7}
                                message="No materials resolved for this step."
                                tdStyle={lvSubTd()}
                            />
                        )}
                        {r.materials.map((m, i) => (
                            <tr key={m.item_id + String(i)} style={lvSubRow(i)}>
                                <td style={lvSubTd()}>
                                    <span style={{ fontWeight: m.is_substrate ? 'bold' : 'normal' }}>
                                        {m.item_code || '—'}
                                    </span>
                                    <span style={{ color: '#666', marginLeft: 6 }}>{m.item_name}</span>
                                    {m.is_substrate && (
                                        <span style={{ marginLeft: 6, fontSize: 9, color: '#0058e6', fontWeight: 'bold' }}>
                                            GATES
                                        </span>
                                    )}
                                    {/* The component's own variant AND size, under its name. Together
                                        they are the bucket the Free pool / Allocated figures on this row
                                        were drawn from — stock is keyed by (item, variant, size), so an
                                        item with two variants or two sizes is that many separate piles
                                        and the numbers are unreadable without knowing which one you are
                                        looking at. No size chip = unsized, pooled across sizes. */}
                                    <span style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                        <AttributeValueChips
                                            valueIds={m.attribute_value_ids}
                                            attributes={attributes}
                                            style={{ display: 'flex' }}
                                        />
                                        {m.size_label && <VariantChips size={m.size_label} />}
                                    </span>
                                </td>
                                {m.is_beam ? (
                                    <>
                                        {/* Mounting is a beam's staging: Staged = kg up on this loom,
                                            Free pool / Allocated = warped lots still in the beam store.
                                            Slot counts are deliberately not shown. */}
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{withUom(m.required_qty, m.uom)}</td>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{m.mounted_pcs > 0 ? num(m.staged_qty) : '—'}</td>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{num(m.on_hand_qty)}</td>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{num(m.allocated_qty)}</td>
                                        <td style={{
                                            ...lvSubTd(), textAlign: 'right',
                                            // Amber, not red: a warp running out mid-run is normal — the
                                            // floor mounts the next beam — so it must not read like a
                                            // blocking substrate shortfall.
                                            color: m.shortfall_qty > 1e-6 ? '#b8860b' : undefined,
                                        }}>
                                            {m.shortfall_qty > 1e-6 ? num(m.shortfall_qty) : '—'}
                                        </td>
                                        <td style={lvSubTd()}>
                                            {m.mounted_pcs > 0
                                                ? (m.shortfall_qty > 1e-6 ? 'mounted · runs out mid-order' : 'mounted on loom')
                                                : m.store_pcs > 0
                                                    ? `${m.store_pcs} beam${m.store_pcs > 1 ? 's' : ''} warped, in beam store — mount on loom`
                                                    : m.on_hand_qty > 1e-6
                                                        ? 'warped beams taken by earlier orders'
                                                        : 'not warped yet'}
                                        </td>
                                    </>
                                ) : (
                                    <>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{withUom(m.required_qty, m.uom)}</td>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{num(m.staged_qty)}</td>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{num(m.on_hand_qty)}</td>
                                        <td style={{ ...lvSubTd(), textAlign: 'right' }}>{num(m.allocated_qty)}</td>
                                        <td style={{
                                            ...lvSubTd(), textAlign: 'right',
                                            color: m.shortfall_qty > 0 ? statusColor('SHORT') : undefined,
                                            fontWeight: m.shortfall_qty > 0 ? 'bold' : 'normal',
                                        }}>{m.shortfall_qty > 0 ? num(m.shortfall_qty) : '—'}</td>
                                        <td style={lvSubTd()}>
                                            {m.incoming_qty > 0
                                                ? `${num(m.incoming_qty)} on ${m.incoming_mo_code || 'order'}${m.incoming_eta ? ` · ${shortDate(m.incoming_eta)}` : ''}`
                                                : '—'}
                                        </td>
                                    </>
                                )}
                            </tr>
                        ))}
                    </tbody>
                </table>
                <div style={{ marginTop: 6, fontSize: 10, color: '#666' }}>
                    Free pool is what remained after higher-priority orders in this queue took their share —
                    not the plant total for the item. For warp beams, Staged is what is mounted on the loom and
                    Free pool is warped beams still in the beam store.
                </div>
            </ExpandedRowPanelBody>
        </ExpandedRowPanel>
    );

    return (
        <ShellWindow fill="page" className="fade-in">
            {/* Center-type tabs — same set and order as Work Orders' (centerTypeTabs). */}
            <Tabs<string> tabs={typeTabs} activeKey={centerType || 'ALL'} onChange={onCenterType} />
            {Toolbar}
            {MaterialPanel}

            <div style={{ flex: 1, minHeight: 0, overflow: 'auto', background: '#ffffff' }}>
                <ResizableTable data-cols="work-queue" defaults={WQ_COL_W} style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed', fontFamily: font, fontSize: 11}}>
                    {/* Fixed widths, independent of row content — otherwise switching center-type/verdict
                        filters (which change what each row's cells contain) reflows column widths. */}
                    <thead style={lvThead()}>
                        <tr>
                            <th style={lvTh()}></th>
                            <th style={{ ...lvTh(), textAlign: 'right' }}>#</th>
                            <th style={lvTh()}>Work Order</th>
                            <th style={lvTh()}>Order / Item</th>
                            <th style={lvTh()}>Variant</th>
                            <th style={lvTh()}>Work Centre</th>
                            <th style={{ ...lvTh(), textAlign: 'right' }}>Qty</th>
                            <th style={lvTh()}>Gating Material</th>
                            <th style={{ ...lvTh(), textAlign: 'right' }}>Need</th>
                            <SortableTh
                                sort={colSort} colKey="have" onSort={toggleSort}
                                style={{ ...lvTh(), textAlign: 'right' }}
                                title="Sort by coverage - how much of its gating material each order actually holds. Click again to reverse, a third time to go back to the chip sort."
                            >Have</SortableTh>
                            <th style={lvTh()}>Scheduled</th>
                            <th style={lvTh()}>Verdict</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading && rows.length === 0 && <TableSkeleton rows={SKEL_PAGE_ROWS} cols={12} />}
                        {!loading && rows.length === 0 && (
                            <tr><td colSpan={12}>
                                <XPEmptyState flat
                                    icon="bi-list-ol"
                                    message={centerType
                                        ? `No open work orders at ${centerType}.`
                                        : 'No open work orders. Create work orders on the Work Orders page to populate the queue.'}
                                />
                            </td></tr>
                        )}
                        {rows.map((r, i) => {
                            const rowKey = r.work_order_id || r.mo_id;
                            const open = expanded === rowKey;
                            const short = r.substrate_required_qty - r.substrate_available_qty;
                            return (
                                <React.Fragment key={rowKey}>
                                    <tr
                                        style={{
                                            ...lvRow(i),
                                            ...(open ? { background: rowStateBg('expanded') } : {}),
                                            cursor: 'pointer',
                                            borderLeft: `3px solid ${statusColor(r.verdict)}`,
                                        }}
                                        onClick={() => setExpanded(open ? null : rowKey)}
                                    >
                                        <ExpanderCell expanded={open} onToggle={() => setExpanded(open ? null : rowKey)} label="work order detail" />
                                        <td style={{ ...lvTd(), textAlign: 'right', color: '#888' }}>
                                            {(page - 1) * PAGE_SIZE + i + 1}
                                        </td>
                                        <td style={{ ...lvTd(), overflow: 'hidden' }}>
                                            {r.is_released ? (
                                                <>
                                                    <div style={{ minWidth: 0 }}>
                                                        <CodeChip
                                                            code={r.work_order_code || '—'} link
                                                            style={canOpenWO ? codeBadge : codeBadgeFlat}
                                                            title={canOpenWO ? `Open ${r.work_order_code} in Work Orders` : undefined}
                                                            onClick={canOpenWO && r.work_order_code
                                                                ? goTo(`/work-orders?wo=${encodeURIComponent(r.work_order_code)}`)
                                                                : undefined}
                                                        />
                                                    </div>
                                                    <div style={{ ...ellipsis, fontSize: 10, color: '#666' }}>{r.work_order_name}</div>
                                                </>
                                            ) : (
                                                <>
                                                    <span style={{
                                                        fontSize: 10, fontWeight: 'bold',
                                                        color: statusColor('NOT_RELEASED'),
                                                    }}>NO WORK ORDER</span>
                                                    <div style={{ ...ellipsis, fontSize: 9, color: '#888' }}>
                                                        {HINT_LABEL[r.release_hint_source] || r.release_hint_source}
                                                    </div>
                                                </>
                                            )}
                                        </td>
                                        <td style={{ ...lvTd(), overflow: 'hidden' }}>
                                            <div style={{ minWidth: 0 }}>
                                                <CodeChip
                                                    code={r.mo_code || '—'} link
                                                    style={canOpenMO ? codeBadge : codeBadgeFlat}
                                                    title={canOpenMO ? `Open ${r.mo_code} in Manufacturing Orders` : undefined}
                                                    onClick={canOpenMO && r.mo_code
                                                        ? goTo(`/manufacturing-orders?mo=${encodeURIComponent(r.mo_code)}`)
                                                        : undefined}
                                                />
                                            </div>
                                            <div style={{ ...ellipsis, fontSize: 10, color: '#666' }}>
                                                {r.item_code} {r.item_name ? `· ${r.item_name}` : ''}
                                            </div>
                                        </td>
                                        <td style={{ ...lvTd(), overflow: 'hidden', whiteSpace: 'normal' }}>
                                            {/* The shared variant badges — combo, size, colour variant, shade,
                                                pending lab dip — in the one order every floor screen uses. The
                                                queue sits beside the loom and vessel cards in a PIC's day, so
                                                it must not name a variant differently from them. Wraps rather
                                                than clips: a size chip dropped off the right edge is the one
                                                thing that makes two MOs look identical. */}
                                            {(r.combo_label || r.size_label || r.color_label
                                              || r.color_code || r.labdip_variant_code) ? (
                                                <VariantChips
                                                    combo={r.combo_label}
                                                    size={r.size_label}
                                                    colorVariant={r.color_label}
                                                    colorCode={r.color_code}
                                                    colorName={r.color_name}
                                                    colorHex={r.color_hex}
                                                    labdipCode={r.labdip_variant_code}
                                                    style={{ flexWrap: 'wrap', rowGap: 2 }}
                                                />
                                            ) : <span style={{ color: '#888' }}>—</span>}
                                        </td>
                                        <td style={{ ...lvTd(), overflow: 'hidden' }}>
                                            <WorkCenterChip type={r.work_center_type} name={r.work_center_name} />
                                        </td>
                                        <td style={{ ...lvTd(), textAlign: 'right' }}>{num(r.qty)}</td>
                                        <td style={{ ...lvTd(), ...ellipsis }}>
                                            {r.substrate_item_code || '—'}
                                            {r.chemical_shortfall_count > 0 && (
                                                <span
                                                    title="Auxiliary chemicals are short. They do not block the order — expand to see which."
                                                    style={{ marginLeft: 6, fontSize: 9, fontWeight: 'bold', color: '#b8860b' }}
                                                >+{r.chemical_shortfall_count} CHEM</span>
                                            )}
                                        </td>
                                        <td style={{ ...lvTd(), textAlign: 'right' }}>
                                            {withUom(r.substrate_required_qty, r.substrate_uom)}
                                        </td>
                                        <td style={{
                                            ...lvTd(), textAlign: 'right',
                                            color: short > 1e-6 ? statusColor('SHORT') : undefined,
                                            fontWeight: short > 1e-6 ? 'bold' : 'normal',
                                        }}>
                                            {num(r.substrate_available_qty)}
                                            {/* Have is what this order claimed (capped at its need); the
                                                gating material's Free pool may hold more, which stays free
                                                for the next order. Shown so the row reads like its panel. */}
                                            {(() => {
                                                const free = freeBeyondHave(r);
                                                return free == null ? null : (
                                                    <div style={{ fontSize: 10, fontWeight: 'normal', color: '#666', whiteSpace: 'nowrap' }}
                                                        title="Free pool — what was free when this order's turn came. Have is the part it claims; the rest stays free for the next order.">
                                                        {num(free)} free
                                                    </div>
                                                );
                                            })()}
                                        </td>
                                        <td style={lvTd()} title={DATE_SOURCE_LABEL[r.date_source] || r.date_source}>
                                            <span style={{
                                                color: r.is_overdue ? statusColor('SHORT') : undefined,
                                                fontWeight: r.is_overdue ? 'bold' : 'normal',
                                            }}>
                                                {shortDate(r.priority_date)}
                                                {r.is_overdue && <i className="bi bi-exclamation-triangle-fill" style={{ marginLeft: 4 }} />}
                                            </span>
                                            <div style={{
                                                fontSize: 9,
                                                color: r.date_source === 'created' ? '#b8860b' : '#888',
                                            }}>{DATE_SOURCE_LABEL[r.date_source] || r.date_source}</div>
                                        </td>
                                        <td style={lvTd()} title={VERDICT_HELP[r.verdict] || ''}>
                                            <StatusChip status={r.verdict} />
                                            {r.verdict_detail && (
                                                <div style={{ fontSize: 10, color: '#666', marginTop: 2 }}>
                                                    {r.verdict_detail}
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                    {open && (
                                        <tr>
                                            <td colSpan={12} style={{ padding: 0 }}>{renderMaterials(r)}</td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </tbody>
                </ResizableTable>
            </div>

            <Pager page={page} total={total} pageSize={PAGE_SIZE} onPageChange={setPage} />
            <XPStatusBar right={`${centerType || 'All work centres'} · sorted by ${sort === 'date' ? 'schedule' : 'readiness'}`}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <span>{total} shown</span>
                    <StatusCountPill status="READY" label="startable" count={startable} title="Ready or staged — can start now" />
                    <StatusCountPill status="PARTIAL" label="partial" count={counts.PARTIAL || 0} title="Some material available, not all" />
                    <StatusCountPill status="SHORT" label="blocked" count={blocked} title="Short, or waiting on an upstream order" />
                    <StatusCountPill status="OVERDUE" label="overdue" count={overdueCount} title="Past the planned date and not started" />
                    <StatusCountPill status="NOT_RELEASED" label="unreleased" count={unreleasedCount} title="No work order yet" />
                </span>
            </XPStatusBar>
        </ShellWindow>
    );
}
