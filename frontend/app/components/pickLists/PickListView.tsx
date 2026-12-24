'use client';

import React, { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useData } from '../../context/DataContext';
import { usePaginatedFetch } from '../../context/usePaginatedList';
import { useUser } from '../../context/UserContext';
import { useRememberedTab } from '../../hooks/useRememberedTab';
import { useTimezone } from '../../context/TimezoneContext';
import { useToast } from '../shared/Toast';
import { useConfirm } from '../../context/ConfirmContext';
import { LotChip, LotChips, LotChipRow } from '../shared/LotChips';
import { XPStatusBar, XPEmptyState, SkeletonValue, TableSkeleton, TableBlockSkeleton, useTableSkeletonMetrics, StatusChip, Chip, statusTint, useFloatingMenu, MenuTriggerButton, FloatingMenu, XPActionButton, CODE_FONT, CHIP_RADIUS, XP_BTN, ProgressBar } from '../shared/xpTheme';
import { DateRange } from '@bryanadamg/terras-ui/components/Field';
import { ExpandedRowPanel, rowStateBg, useSortable } from '@bryanadamg/terras-ui/components/Table';
import { progressToneColor } from '@bryanadamg/terras-ui/components/ProgressBar';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import { LV_XP_FONT, lvBtn, lvInput, lvTd, lvLabel, lvRow, lvSubTh, lvSubTd, lvSubRow, ExpanderCell, lvThSticky, lvSubTable, RowCheckboxCell, ResizableTable } from '../shared/listViewTheme';
import { CHECK_COL_W as LV_CHECK_COL_W, SortableTh } from '@bryanadamg/terras-ui/components/Table';
import { ShellWindow, SearchField, RefreshButton } from '../shared/shellTheme';
import ExportExcelButton, { xlsDateTime } from '../shared/ExportExcelButton';
import { toolbar as xpToolbar } from '@bryanadamg/terras-ui/styles';
import { FilterChipBar } from '@bryanadamg/terras-ui/components/FilterChipBar';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import Pager from '../shared/Pager';
import ModalWrapper from '../shared/ModalWrapper';
import { Tabs } from '../shared/Tabs';
const PickListPrintModal = dynamic(() => import('./PickListPrintModal'), { ssr: false });
import TreeSelect, { buildLocationPickerTree } from '../shared/TreeSelect';
import { API_BASE } from '../shared/apiBase';
import { qtyFmt } from '../shared/format';
import { altPerUnit } from '../shared/altUnit';
import { rowMatches } from '../shared/searchMatch';
import ColumnsButton from '../shared/ColumnsButton';


// ── Classic XP theme primitives (match StockOnHandView / LocationsView) ──────
// This view has no modern-theme branch yet (renders the classic look always,
// regardless of the user's theme setting) — inherited from the packing view this
// was split out of, tracked separately.
const xpFont = LV_XP_FONT;
const xpInput: React.CSSProperties = lvInput();
const xpSelect: React.CSSProperties = { ...xpInput, height: 22 };
const xpTableHeader: React.CSSProperties = lvThSticky();
const xpBtn = (extra: React.CSSProperties = {}): React.CSSProperties => lvBtn('default', extra);
const xpBtnGreen = (extra: React.CSSProperties = {}) => lvBtn('success', extra);
const rowStyle = (idx: number): React.CSSProperties => lvRow(idx);
const td: React.CSSProperties = lvTd();
const xpLabel: React.CSSProperties = lvLabel();

const num = (v: any) => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
const PL_STATUS_FILTERS = [
    { value: '', label: 'All' }, { value: 'DRAFT', label: 'Draft' }, { value: 'PICKING', label: 'Picking' },
    { value: 'PICKED', label: 'Picked' }, { value: 'DISPATCHED', label: 'Dispatched' }, { value: 'CANCELLED', label: 'Cancelled' },
];
const PL_PAGE_SIZE = 20;
const OPEN_STATUSES = ['DRAFT', 'PICKING', 'PICKED'];
type PLTab = 'lists' | 'topick';

export default function PickListView() {
    // partners/locations/attributes/companyProfile/itemIndex come from DataContext
    // master data (loaded on initial app load). Pick lists, sales orders and stock
    // balances are all fetched here scoped to what's actually on screen.
    const { partners, locations, attributes, companyProfile, itemIndex, authFetch } = useData();
    const { formatDate: tzDate, formatDateTime: tzDateTime, timezone } = useTimezone();
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const { hasPermission } = useUser();
    const canCreate = hasPermission('pick_list.create');
    const canDelete = hasPermission('pick_list.delete');
    const canPrint = hasPermission('pick_list.print');

    // Two surfaces for one planner: "To Pick" is the release board (which order
    // do I cut a list for next), "Pick Lists" is the register of lists already
    // cut. Same user, same permission — tabs, not separate pages.
    //
    // The board lands first: opening this page is nearly always "what should ship
    // next", and the Pick row on the board is the only way to create a list, so
    // the register is the follow-up view rather than the entry point.
    const [tab, setTab] = useRememberedTab<PLTab>('pick-lists', 'topick', ['topick', 'lists']);

    // Page window, fetch, loading flag and the stale-response race guard all come
    // from the shared hook (context/usePaginatedList.ts), including the debounced
    // server-side `?search=`. Otherwise unfiltered — every pick list, newest first.
    const [plStatus, setPlStatus] = useState('');
    const [plFrom, setPlFrom] = useState('');
    const [plTo, setPlTo] = useState('');
    const {
        rows: pickLists, total: plTotal, loading, page: plPage, setPage: setPlPage,
        refetch: reloadPickLists, searchInput: plSearch, setSearch: setPlSearch, fetchAll: fetchAllPickLists,
    } = usePaginatedFetch<any>({
        endpoint: `${API_BASE}/pick-lists`,
        authFetch,
        pageSize: PL_PAGE_SIZE,
        params: { status: plStatus, date_from: plFrom, date_to: plTo, tz: timezone },
    });

    const [openCount, setOpenCount] = useState(0);
    const [dispatchedCount, setDispatchedCount] = useState(0);
    // Only loaded once the release board is opened — `pickable-orders` scores
    // every open SO line by line, so it is not cheap enough to prefetch for a
    // tab badge the user may never look at.
    const [pickableSOs, setPickableSOs] = useState<any[]>([]);
    const [pickableLoading, setPickableLoading] = useState(false);
    const [pickableLoaded, setPickableLoaded] = useState(false);
    // Skeleton sizing: measure one real row so the placeholders shown on the next
    // load are exactly as tall as the rows that replace them.
    const listBodyRef = useRef<HTMLTableSectionElement>(null);
    const skel = useTableSkeletonMetrics('pick-lists', listBodyRef, pickLists.length > 0);
    const [editing, setEditing] = useState<any | null>(null);
    // Kartu Picking — the floor card, distinct from the Surat Jalan above it.
    const [printCard, setPrintCard] = useState<any | null>(null);
    // One row open at a time, same as the packing order and WO lists.
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const { openId: menuOpenId, pos: menuPos, toggle: menuToggle, close: menuClose } = useFloatingMenu(160);

    const itemById = useMemo(() => {
        const m: Record<string, any> = {};
        Object.entries(itemIndex || {}).forEach(([id, v]: [string, any]) => { m[id] = { id, ...v }; });
        return m;
    }, [itemIndex]);

    const locPickerTreeOptions = useMemo(() => buildLocationPickerTree(locations || []), [locations]);
    const locationById = useMemo(() => {
        const m: Record<string, any> = {};
        (locations || []).forEach((l: any) => { m[String(l.id)] = l; });
        return m;
    }, [locations]);

    // Cheap total-only lookups (size=1) for the status-bar counts.
    const loadCounts = useCallback(async () => {
        const [openRes, sRes] = await Promise.all([
            Promise.all(OPEN_STATUSES.map(s => authFetch(`${API_BASE}/pick-lists?status=${s}&page=1&size=1`))),
            authFetch(`${API_BASE}/pick-lists?status=DISPATCHED&page=1&size=1`),
        ]);
        let open = 0;
        for (const r of openRes) { if (r.ok) { const d = await r.json(); open += d.total || 0; } }
        setOpenCount(open);
        if (sRes.ok) { const d = await sRes.json(); setDispatchedCount(d.total || 0); }
    }, [authFetch]);

    // Re-pull the current page and the status-bar counts after a mutation. The list
    // fetch itself lives in the hook, so this is just its refetch plus the counts.
    const loadAll = useCallback(async () => {
        reloadPickLists();
        await loadCounts();
    }, [reloadPickLists, loadCounts]);

    useEffect(() => { loadCounts(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // One readiness call instead of "every open SO" + "every draft": the server
    // scores each order's packed cartons against what it still owes, so the picker
    // sees what can actually ship rather than the whole order book.
    const loadPickable = useCallback(async () => {
        setPickableLoading(true);
        try {
            const res = await authFetch(`${API_BASE}/pick-lists/pickable-orders`);
            setPickableSOs(res.ok ? (await res.json() || []) : []);
            setPickableLoaded(true);
        } finally {
            setPickableLoading(false);
        }
    }, [authFetch]);

    // Board data is fetched on first visit to the tab and then kept — creating a
    // list refreshes it explicitly, so re-scoring on every tab flip would only
    // re-pay the N+1 for an unchanged answer.
    useEffect(() => {
        if (tab === 'topick' && !pickableLoaded && !pickableLoading) loadPickable();
    }, [tab, pickableLoaded, pickableLoading, loadPickable]);

    // Clicking "Pick" no longer commits straight to a DRAFT — it previews what
    // the server would auto-fill (FIFO, whole cartons) so the planner can
    // uncheck one before anything is written. This matters when the only
    // carton covering a line overshoots what's still owed (packed extra for
    // tolerance/reject allowance) and that surplus should stay in stock.
    const [suggestFor, setSuggestFor] = useState<any | null>(null);
    const [suggestGroups, setSuggestGroups] = useState<any[]>([]);
    const [suggestLoading, setSuggestLoading] = useState(false);
    const [creatingPL, setCreatingPL] = useState(false);

    const openSuggestFor = async (so: any) => {
        setSuggestFor(so);
        setSuggestGroups([]);
        setSuggestLoading(true);
        try {
            const res = await authFetch(`${API_BASE}/pick-lists/suggest?sales_order_id=${so.id}`);
            setSuggestGroups(res.ok ? (await res.json() || []) : []);
        } finally {
            setSuggestLoading(false);
        }
    };

    const createWithLines = async (so: any, lines: any[]) => {
        setCreatingPL(true);
        try {
            const res = await authFetch(`${API_BASE}/pick-lists`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sales_order_id: so.id, lines }),
            });
            if (res.ok) {
                const pl = await res.json();
                // The order just consumed cartons — re-score the board before the
                // planner returns to it. They stay ON the board: creating a pick
                // list is one step of working down a queue of orders, and jumping
                // to the Lists tab with the new list open made every planner close
                // a modal and navigate back to cut the next one.
                await Promise.all([loadAll(), loadPickable()]);
                setSuggestFor(null);
                showToast(`Pick list ${pl.code} created`, 'success');
            } else {
                const err = await res.json().catch(() => ({}));
                showToast(`Error: ${err.detail || 'could not create'}`, 'danger');
            }
        } finally {
            setCreatingPL(false);
        }
    };

    // Break a carton down to what the order still owes. The box is a Batch row,
    // so this is the same `/batches/{id}/split` the Lot page uses — it peels the
    // shipping piece off into its own carton and leaves the remainder in the
    // finished-goods store as a carton of its own, pickable on a later order.
    //
    // The result is applied to the loaded suggestion instead of re-running it:
    // a re-suggest is FIFO over created_at, so it would either take the (older)
    // remainder back or drop the (newer) piece, i.e. undo the planner's split.
    const splitCarton = async (group: any, carton: any, shipQty: number, shipAlt: number | null) => {
        const res = await authFetch(`${API_BASE}/batches/${carton.batch_id}/split`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                qty: shipQty,
                alt_qty: shipAlt,
                reason: `Pick split for SO ${suggestFor?.po_number || ''}`.trim(),
            }),
        });
        if (!res.ok) {
            const e = await res.json().catch(() => ({}));
            showToast(`Error: ${e.detail || 'could not split carton'}`, 'danger');
            return null;
        }
        const child = await res.json();
        const parentAlt = carton.alt_qty == null ? null
            : Math.max(0, Math.round((num(carton.alt_qty) - num(child.alt_qty)) * 10000) / 10000);
        setSuggestGroups(gs => gs.map((g: any) => g.sales_order_line_id !== group.sales_order_line_id ? g : {
            ...g,
            cartons: (g.cartons || []).flatMap((c: any) => c.batch_id !== carton.batch_id ? [c] : [
                // The piece that ships — same physical identity, its own box number.
                { ...c, batch_id: child.id, batch_number: child.batch_number, package_no: child.package_no, qty: shipQty, alt_qty: child.alt_qty ?? null },
                // The remainder, staying in stock.
                { ...c, qty: Math.round((num(c.qty) - shipQty) * 10000) / 10000, alt_qty: parentAlt },
            ]),
        }));
        showToast(`Carton split — ${child.batch_number} ships, ${carton.batch_number} stays in stock`, 'success');
        return { childId: String(child.id), parentId: String(carton.batch_id) };
    };

    const deletePL = async (pl: any) => {
        const ok = await confirm({ title: 'Delete Pick List', message: `Delete ${pl.code}?`, confirmText: 'Delete', variant: 'danger' });
        if (!ok) return;
        const res = await authFetch(`${API_BASE}/pick-lists/${pl.id}`, { method: 'DELETE' });
        if (res.ok) { showToast('Pick list deleted', 'success'); loadAll(); }
        else { const e = await res.json().catch(() => ({})); showToast(`Error: ${e.detail || 'failed'}`, 'danger'); }
    };

    // Tab badge counts orders that can actually be picked today, not every open
    // order — a board full of un-packed orders is not work waiting on the planner.
    const readyCount = useMemo(
        () => pickableSOs.filter((so: any) => num(so.cartons_ready) > 0).length,
        [pickableSOs],
    );

    const plPages = Math.max(1, Math.ceil(plTotal / PL_PAGE_SIZE));
    const clampedPage = Math.min(plPage, plPages);

    const cartonProgress = (pl: any) => {
        const cartons = (pl.lines || []).filter((l: any) => l.batch_id);
        if (!cartons.length) return '—';
        return `${cartons.filter((l: any) => l.picked_at).length}/${cartons.length}`;
    };

    const PL_COLS = 10; // chevron + 8 data cols + actions

    // Expanded row — same three-pane shape as the packing order and WO list
    // panels (info, the physical units, the log/summary). Everything rendered
    // here is already on the list payload (`_load_options` eager-loads lines with
    // item + batch), so opening a row costs no fetch.
    const renderPickDetail = (pl: any) => {
        const lines: any[] = pl.lines || [];
        const cartons = lines.filter((l: any) => l.batch_id);
        const pickedCount = cartons.filter((l: any) => l.picked_at).length;
        const srcName = locationById?.[String(pl.source_location_id)]?.name || null;

        // Per-item roll-up across cartons: what actually goes on the Surat Jalan.
        const byItem: Record<string, { code: string; name: string; qty: number; cartons: number; picked: number; uom: string }> = {};
        for (const l of lines) {
            const key = String(l.item_id);
            const it = itemById[key];
            const row = byItem[key] || (byItem[key] = {
                code: l.item_code || it?.code || key,
                name: l.item_name || it?.name || '',
                qty: 0, cartons: 0, picked: 0,
                uom: l.item_uom || it?.uom || '',
            });
            row.qty += num(l.qty_picked);
            if (l.batch_id) { row.cartons += 1; if (l.picked_at) row.picked += 1; }
        }
        const itemRows = Object.values(byItem);

        const colHeader: React.CSSProperties = {
            fontSize: 9, fontWeight: 'bold', textTransform: 'uppercase', color: '#555',
            letterSpacing: 0.5, borderBottom: '1px solid #c0bdb5', paddingBottom: 2, marginBottom: 4,
        };
        const infoRow = (label: string, val: React.ReactNode) => (
            <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 6, marginBottom: 1, fontSize: 9 }}>
                <span style={{ color: '#888' }}>{label}</span>
                <span style={{ fontWeight: 'bold', color: '#222', textAlign: 'right', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{val}</span>
            </div>
        );
        // Dense: this table shares its row with two other panes in the grid below.
        const th = lvSubTh();
        const td = lvSubTd();

        return (
            <tr key={`${pl.id}-detail`}>
                <td colSpan={PL_COLS} style={{ padding: 0 }}>
                    <ExpandedRowPanel>
                        <div style={{
                            display: 'grid', gridTemplateColumns: '250px minmax(280px, 1fr) 260px',
                            border: '1px solid #7f9db9', fontFamily: xpFont, fontSize: 10,
                        }}>
                            {/* Info + QC + where the goods went */}
                            <div style={{ borderRight: '1px solid #c0bdb5', padding: '6px 8px', background: '#f5f4ef' }}>
                                <div style={colHeader}>Info</div>
                                {infoRow('Sales Order', pl.sales_order_code || '—')}
                                {infoRow('Customer', pl.customer_name || '—')}
                                {infoRow('Pick from', srcName || 'any location')}
                                {infoRow('Cartons', `${pickedCount} / ${cartons.length} scanned`)}
                                <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                                <div style={colHeader}>QC</div>
                                {infoRow('Passed', pl.qc_passed
                                    ? <span style={{ color: '#0a3e0a' }}>yes</span>
                                    : <span style={{ color: '#a00000' }}>not yet</span>)}
                                {infoRow('Inspector', pl.qc_inspector || '—')}
                                {infoRow('Checked', pl.qc_at ? tzDateTime(pl.qc_at) : '—')}
                                <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                                {/* The delivery note itself lives on the Dispatch
                                    page — this only says where the goods went. */}
                                <div style={colHeader}>Loading Deck</div>
                                {infoRow('Shipment', pl.shipment_code || 'not staged')}
                                {infoRow('Deck status', pl.shipment_status || '—')}
                                <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                                {infoRow('Created', pl.created_at ? tzDateTime(pl.created_at) : '—')}
                                {infoRow('Dispatched', pl.dispatched_at ? tzDateTime(pl.dispatched_at) : '—')}
                                {pl.notes && (
                                    <div style={{ marginTop: 4, padding: '2px 5px', background: '#fffbe6', border: '1px solid #e0d080', fontSize: 9, fontStyle: 'italic', color: '#666' }}>
                                        {pl.notes}
                                    </div>
                                )}
                            </div>

                            {/* Carton lines — the floor's scan sheet */}
                            <div style={{ borderRight: '1px solid #c0bdb5', padding: '6px 8px', background: '#f5f4ef', overflow: 'hidden' }}>
                                <div style={{ ...colHeader, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span>Cartons ({cartons.length})</span>
                                    {cartons.length > 0 && (
                                        <span style={{ color: pickedCount === cartons.length ? '#0a3e0a' : '#b8860b' }}>
                                            {pickedCount} scanned
                                        </span>
                                    )}
                                </div>
                                {lines.length === 0 ? (
                                    <div style={{ color: '#aaa', fontStyle: 'italic', fontSize: 9 }}>
                                        No lines — nothing was packed for this order when it was created.
                                    </div>
                                ) : (
                                    <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                                        <table style={{ ...lvSubTable(), border: 'none' }}>
                                            <thead>
                                                <tr>
                                                    <th style={{ ...th, width: 24 }}>#</th>
                                                    <th style={th}>Lot</th>
                                                    <th style={th}>Item</th>
                                                    <th style={th}>Contents</th>
                                                    <th style={{ ...th, width: 78 }}>Packaging</th>
                                                    <th style={{ ...th, textAlign: 'right', width: 72 }}>Qty</th>
                                                    {/* Brutto per carton — the figure the loading deck counts
                                                        the load by and the carrier bills on. */}
                                                    <th style={{ ...th, textAlign: 'right', width: 62 }}>Gross</th>
                                                    <th style={{ ...th, width: 96 }}>Scanned</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {/* No zebra — the only row fill is the picked-green
                                                    confirmation, which is the floor's actual signal. */}
                                                {lines.map((l: any, li: number) => (
                                                    <tr key={l.id} style={lvSubRow(li, { fill: l.picked_at ? '#eef7ee' : undefined })}>
                                                        <td style={{ ...td, color: '#888' }}>{l.package_no ?? '—'}</td>
                                                        <td style={{ ...td, fontFamily: CODE_FONT, color: '#00309c', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}
                                                            title={l.batch_number || undefined}>
                                                            {/* No batch = a bulk line from before pick lists became carton-only. */}
                                                            {l.batch_number || <span style={{ fontFamily: xpFont, color: '#b8860b' }}>bulk line</span>}
                                                        </td>
                                                        <td style={{ ...td, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 130 }}
                                                            title={l.item_name || undefined}>
                                                            {l.item_code || itemById[String(l.item_id)]?.code || '—'}
                                                        </td>
                                                        {/* What is in the CARTON, not what the order line asked for:
                                                            an SO running several sizes or shades ships them out of
                                                            one pick list, and the colour on the line above is the
                                                            ordered one. Same chips as the editor modal and the
                                                            Kartu Packing, off the carton's own stock key. A bulk
                                                            line has no carton, so its stamped size is all there is. */}
                                                        <td style={td}>
                                                            {l.carton_identity ? (
                                                                <LotChipRow>
                                                                    <LotChips batch={l.carton_identity} />
                                                                </LotChipRow>
                                                            ) : l.size_label ? (
                                                                <LotChip tone="size" title={`Size: ${l.size_label}`}>{l.size_label}</LotChip>
                                                            ) : (
                                                                <span style={{ color: '#bbb' }}>—</span>
                                                            )}
                                                        </td>
                                                        <td style={{ ...td, color: '#555', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 78 }}
                                                            title={l.packaging_type_name || undefined}>
                                                            {l.packaging_type_name || '—'}
                                                        </td>
                                                        <td style={{ ...td, textAlign: 'right', fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                                                            {num(l.qty_picked).toFixed(2)}
                                                            <span style={{ color: '#888', fontWeight: 'normal', marginLeft: 2 }}>
                                                                {l.item_uom || itemById[String(l.item_id)]?.uom || ''}
                                                            </span>
                                                        </td>
                                                        <td style={{ ...td, textAlign: 'right', color: '#555', whiteSpace: 'nowrap' }}
                                                            title={l.gross_weight_kg != null && l.net_weight_kg != null
                                                                ? `Net ${num(l.net_weight_kg).toFixed(2)} kg + tare` : undefined}>
                                                            {l.gross_weight_kg != null ? `${num(l.gross_weight_kg).toFixed(2)}` : '—'}
                                                        </td>
                                                        <td style={{ ...td, color: '#555', whiteSpace: 'nowrap' }}>
                                                            {l.picked_at
                                                                ? <span title={l.picked_by ? `by ${l.picked_by}` : undefined} style={{ color: '#0a3e0a' }}>
                                                                    {tzDateTime(l.picked_at)}
                                                                </span>
                                                                : <span style={{ color: '#aaa' }}>pending</span>}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>

                            {/* What ships, per item */}
                            <div style={{ padding: '6px 8px', background: '#f5f4ef', overflow: 'hidden' }}>
                                <div style={colHeader}>Shipping ({itemRows.length} item{itemRows.length === 1 ? '' : 's'})</div>
                                {itemRows.length === 0 ? (
                                    <div style={{ color: '#aaa', fontStyle: 'italic', fontSize: 9 }}>Nothing allocated.</div>
                                ) : (
                                    <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                                        {itemRows.map(r => (
                                            <div key={r.code} style={{ marginBottom: 3, paddingBottom: 3, borderBottom: '1px solid #e8e6e0' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4, fontSize: 9 }}>
                                                    <span style={{ fontWeight: 'bold', color: '#222', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.name}>
                                                        {r.code}
                                                    </span>
                                                    <span style={{ fontWeight: 'bold', color: '#000080', whiteSpace: 'nowrap' }}>
                                                        {r.qty.toLocaleString()} {r.uom}
                                                    </span>
                                                </div>
                                                <div style={{ fontSize: 9, color: '#888' }}>
                                                    {r.cartons > 0
                                                        ? `${r.picked}/${r.cartons} carton${r.cartons === 1 ? '' : 's'} scanned`
                                                        : 'bulk line'}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    </ExpandedRowPanel>
                </td>
            </tr>
        );
    };

    return (
        <ShellWindow fill="page" className="fade-in" style={{ fontFamily: xpFont }}>
            {/* No "New Pick List" button: a list is only ever created from a scored
                order on the board, so the Pick action lives on the row that says
                whether the order can be picked at all. */}
            <Tabs<PLTab>
                activeKey={tab}
                onChange={setTab}
                tabs={[
                    { key: 'topick' as const, label: pickableLoaded ? `To Pick (${readyCount})` : 'To Pick', icon: 'bi-box-arrow-in-down' },
                    { key: 'lists' as const, label: 'Pick Lists', icon: 'bi-clipboard-check' },
                ]}
            />
            {tab === 'topick' ? (
                <SOPickerBoard
                    pickableSOs={pickableSOs}
                    loading={pickableLoading}
                    tzDate={tzDate}
                    canManage={canCreate}
                    onRefresh={loadPickable}
                    onPick={openSuggestFor}
                />
            ) : (
            <>
            <div style={xpToolbar()}>
                <SearchField value={plSearch} onChange={setPlSearch} placeholder="Search code, SO, customer, SJ…" width={240} />
                <FilterChipBar options={PL_STATUS_FILTERS} value={plStatus} onChange={setPlStatus} />
                <DateRange from={plFrom} to={plTo} onChange={(from, to) => { setPlFrom(from); setPlTo(to); }} />
                <ToolbarCount right>
                    {plTotal.toLocaleString()} pick list{plTotal !== 1 ? 's' : ''}
                </ToolbarCount>
                <RefreshButton onClick={loadAll} />
                <ColumnsButton table="pick-lists" />
                <ExportExcelButton grant="pick_list.export" filename="pick-lists" fetchRows={fetchAllPickLists} disabled={!plTotal} columns={[
                    { label: 'Code', value: pl => pl.code },
                    { label: 'Sales Order', value: pl => pl.sales_order_code },
                    { label: 'Customer', value: pl => pl.customer_name },
                    { label: 'Status', value: pl => pl.status },
                    { label: 'Cartons Picked', value: pl => cartonProgress(pl) },
                    { label: 'Shipment', value: pl => pl.shipment_code },
                    { label: 'Created', value: pl => xlsDateTime(pl.created_at) },
                    { label: 'Dispatched', value: pl => xlsDateTime(pl.dispatched_at) },
                ]} />
            </div>
            <div style={{ flex: 1, overflowY: 'auto', background: '#fff', minHeight: 0 }}>
                <ResizableTable data-cols="pick-lists" style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead>
                        <tr>
                            <th style={{ ...xpTableHeader, width: 22 }} />
                            <th style={xpTableHeader}>Code</th>
                            <th style={xpTableHeader}>Date</th>
                            <th style={xpTableHeader}>Sales Order</th>
                            <th style={xpTableHeader}>Customer</th>
                            <th style={xpTableHeader}>Status</th>
                            <th style={{ ...xpTableHeader, textAlign: 'right' }}>Cartons scanned</th>
                            <th style={xpTableHeader}>Shipment</th>
                            <th style={xpTableHeader}>Dispatched</th>
                            <th style={{ ...xpTableHeader, textAlign: 'right' }}>Actions</th>
                        </tr>
                    </thead>
                    <tbody ref={listBodyRef}>
                        {pickLists.length === 0 && (loading ? (
                            <TableSkeleton rows={SKEL_PAGE_ROWS} cols={skel.cols ?? PL_COLS} tdStyle={td} rowHeight={skel.rowHeight} fillHeight={skel.fillHeight} />
                        ) : (
                            <tr><td colSpan={PL_COLS} style={{ padding: 0 }}>
                                <XPEmptyState icon="bi-clipboard-check" message='No pick lists yet. Click "New Pick List" to pick packed cartons for an order.' />
                            </td></tr>
                        ))}
                        {pickLists.map((pl: any, idx: number) => {
                            const isExpanded = expandedId === String(pl.id);
                            return (
                            <React.Fragment key={pl.id}>
                            <tr
                                style={{ ...rowStyle(idx), ...(isExpanded ? { background: rowStateBg('expanded') } : {}), cursor: 'pointer' }}
                                onClick={() => setExpandedId(prev => prev === String(pl.id) ? null : String(pl.id))}
                            >
                                <ExpanderCell expanded={isExpanded} tdStyle={td} label="pick list detail"
                                    onToggle={() => setExpandedId(prev => prev === String(pl.id) ? null : String(pl.id))} />
                                <td style={{ ...td, fontWeight: 'bold', color: '#00309c' }}>{pl.code}</td>
                                <td style={td}>{pl.created_at ? tzDate(pl.created_at) : '—'}</td>
                                <td style={td}>{pl.sales_order_code || '—'}</td>
                                <td style={td}>{pl.customer_name || '—'}</td>
                                <td style={td}><StatusChip status={pl.status} /></td>
                                <td style={{ ...td, textAlign: 'right' }}>{cartonProgress(pl)}</td>
                                <td style={td}>{pl.shipment_code || '—'}</td>
                                <td style={td}>{pl.dispatched_at ? tzDate(pl.dispatched_at) : '—'}</td>
                                <td style={{ ...td, textAlign: 'right' }} onClick={e => e.stopPropagation()}>
                                    <span style={{ marginRight: 2 }}>
                                        <XPActionButton
                                            tone="primary"
                                            icon="bi-upc-scan"
                                            title={pl.status === 'DISPATCHED' ? 'View' : 'Pick'}
                                            onClick={() => setEditing(pl)}
                                        />
                                    </span>
                                    {canPrint && (
                                        <span style={{ marginRight: 2 }}>
                                            <XPActionButton
                                                tone="neutral"
                                                icon="bi-card-list"
                                                title="Kartu Picking"
                                                onClick={() => setPrintCard(pl)}
                                            />
                                        </span>
                                    )}
                                    <MenuTriggerButton onClick={e => menuToggle(String(pl.id), e)} />
                                </td>
                            </tr>
                            {isExpanded && renderPickDetail(pl)}
                            </React.Fragment>
                            );
                        })}
                    </tbody>
                </ResizableTable>
            </div>
            <Pager page={clampedPage} total={plTotal} pageSize={PL_PAGE_SIZE} onPageChange={setPlPage} hideWhenEmpty />
            </>
            )}

            {menuOpenId && tab === 'lists' && (() => {
                const pl = pickLists.find((x: any) => String(x.id) === menuOpenId);
                if (!pl) return null;
                return (
                    <FloatingMenu
                        pos={menuPos}
                        items={[
                            { key: 'delete', label: 'Delete', icon: 'bi-trash', danger: true, hidden: !(canDelete && pl.status !== 'DISPATCHED'), onClick: () => { menuClose(); deletePL(pl); } },
                        ]}
                    />
                );
            })()}
            <XPStatusBar right={loading && !pickLists.length ? undefined : `${openCount} open · ${dispatchedCount} dispatched`}>
                {tab === 'topick'
                    ? (pickableLoading ? 'Scoring open orders...' : `${pickableSOs.length} open order(s) · ${readyCount} ready to pick`)
                    : (loading ? 'Loading...' : `${plTotal} pick list(s)`)}
            </XPStatusBar>

            {editing && (
                <PickListEditor
                    pl={editing}
                    itemById={itemById}
                    locPickerTreeOptions={locPickerTreeOptions}
                    authFetch={authFetch}
                    onClose={() => setEditing(null)}
                    onSaved={async () => { await loadAll(); }}
                    showToast={showToast}
                />
            )}

            {printCard && (
                <PickListPrintModal
                    pl={printCard}
                    companyProfile={companyProfile}
                    onClose={() => setPrintCard(null)}
                />
            )}

            {suggestFor && (
                <PickListSuggestionModal
                    so={suggestFor}
                    groups={suggestGroups}
                    loading={suggestLoading}
                    creating={creatingPL}
                    itemById={itemById}
                    canSplit={hasPermission('lot.split')}
                    onSplit={splitCarton}
                    onClose={() => setSuggestFor(null)}
                    onConfirm={(lines: any[]) => createWithLines(suggestFor, lines)}
                />
            )}

        </ShellWindow>
    );
}

// ── SO picker ────────────────────────────────────────────────────────────────
// Due-date urgency, in the same 5-family language as StatusChip: red = late,
// amber = this week, grey = comfortable.
function dueChip(days: number | null | undefined) {
    if (days == null) return { bg: '#f0efe8', border: '#c0bdb5', fg: '#666', text: 'no date' };
    if (days < 0) return { bg: '#fbe4e4', border: '#c88', fg: '#900', text: `${-days}d late` };
    if (days === 0) return { bg: '#ffe9c7', border: '#d9a441', fg: '#7a4a00', text: 'due today' };
    if (days <= 7) return { bg: '#fff4e5', border: '#d9a441', fg: '#7a4a00', text: `in ${days}d` };
    return { bg: '#eef2ff', border: '#b0c8f8', fg: '#1a56c4', text: `in ${days}d` };
}

/**
 * Pick readiness board — the planner's release queue, a full tab rather than a
 * dialog because it is a work surface (sortable-width table, urgency chips,
 * coverage bars) that the planner reads alongside the pick list register, not a
 * one-question prompt.
 *
 * Orders are listed soonest-due first, each showing how much of what it still
 * owes is already packed into cartons — packing is upstream of picking, so an
 * order with nothing packed cannot be picked at all (the server rejects it too;
 * this just says so before the click).
 */
// Coverage % — same formula the row itself renders the progress bar with.
const coveragePct = (so: any) => num(so.qty_outstanding) > 0
    ? Math.min(100, Math.round(num(so.qty_ready) / num(so.qty_outstanding) * 100))
    : 0;

// Whole-order fulfilment, in the same three nested stages the SO table draws
// (made >= packed >= dispatched, so they stack on one track rather than add up).
// Coverage answers "is there a carton for what's left"; this answers "how much of
// the order is done" — the last carton of a barely-started order reads 100%
// coverage, and only this tells it apart from one that is nearly shipped.
//
// Drawn in the ALT SELLING UNIT (Pcs, Pic) whenever the server could roll the
// whole order up in one — that is what the customer ordered and what they are
// owed, and it is the same unit the SO table's own bar now uses, so a planner
// moving between the two pages reads one number. The server sends `alt_uom` null
// for an order that mixes alt units or has a line without one, and the row then
// falls back to the kilos rather than adding two unlike counts.
const fulfilment = (so: any) => {
    const useAlt = !!so.alt_uom && num(so.qty_ordered_alt) > 0;
    const ordered = useAlt ? num(so.qty_ordered_alt) : num(so.qty_ordered_base);
    const pct = (v: number) => (ordered > 0 ? Math.min(100, Math.round(v / ordered * 100)) : 0);
    return {
        ordered,
        isAlt: useAlt,
        uom: useAlt ? ` ${so.alt_uom}` : (so.base_uom ? ` ${so.base_uom}` : ''),
        made: num(useAlt ? so.qty_made_alt : so.qty_made),
        packed: num(useAlt ? so.qty_packed_alt : so.qty_packed),
        dispatched: num(useAlt ? so.qty_dispatched_alt : so.qty_dispatched),
        // The kilos behind an alt reading, for the tooltip's second line — the
        // picker still moves weight even when the order is counted in pieces.
        baseOrdered: num(so.qty_ordered_base),
        baseDispatched: num(so.qty_dispatched),
        baseUom: so.base_uom ? ` ${so.base_uom}` : '',
        // Only meaningful for a base reading: an alt roll-up is all-or-nothing, so
        // a line the server could not count sent the whole row back to the kilos.
        unknown: useAlt ? 0 : (Number(so.lines_unknown_base) || 0),
        pct,
    };
};

const fmtQty = qtyFmt(2);

function fulfilmentCell(so: any) {
    const f = fulfilment(so);
    // No derivable denominator on any line (weight-stocked item with no
    // weight-per-yard): say so rather than draw a 0% bar, since the fix is on the
    // item master, not on this order.
    if (f.ordered <= 0) {
        return f.unknown > 0
            ? <span title="Ordered qty can't be restated in the stock UoM — set weight per unit on the item master"
                style={{ fontSize: 9, color: '#8a6d00', display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                <i className="bi bi-exclamation-triangle" style={{ fontSize: 8 }} />no weight
            </span>
            : <span style={{ fontSize: 9, color: '#ccc' }}>—</span>;
    }
    const shipped = f.pct(f.dispatched), packed = f.pct(f.packed), made = f.pct(f.made);
    const title = `Made ${fmtQty(f.made)} · Packed ${fmtQty(f.packed)} · Shipped ${fmtQty(f.dispatched)}`
        + ` — of ${fmtQty(f.ordered)}${f.uom} ordered`
        + (f.isAlt && f.baseOrdered > 0
            ? `
Shipped ${fmtQty(f.baseDispatched)}${f.baseUom} of ${fmtQty(f.baseOrdered)}${f.baseUom}`
            : '')
        + (f.unknown > 0 ? ` (${f.unknown} line(s) excluded: no derivable weight)` : '');
    return (
        <div title={title} style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 78 }}>
            <ProgressBar
                pct={shipped} tone="green"
                secondaryPct={Math.max(0, packed - shipped)} secondaryTone="blue"
                tertiaryPct={Math.max(0, made - packed)} tertiaryTone="gray"
                width={70} height={8}
            />
            <div style={{ fontSize: 9, color: shipped >= 100 ? '#0a3e0a' : '#777' }}>
                {f.dispatched > 0
                    ? `${shipped}% shipped`
                    : f.packed > 0 ? `${packed}% packed`
                    : f.made > 0 ? `${made}% made` : 'not started'}
                {f.unknown > 0 && <i className="bi bi-exclamation-triangle" style={{ fontSize: 8, color: '#8a6d00', marginLeft: 3 }} />}
            </div>
        </div>
    );
}

function SOPickerBoard({ pickableSOs, loading, tzDate, canManage, onRefresh, onPick }: any) {
    // "Ready" filter — hides orders with nothing packed yet, since those can't
    // be picked at all today; the planner's actual queue is the rest.
    const [readyOnly, setReadyOnly] = useState(false);
    // Client-side: the board is one unpaginated array already in memory.
    const [search, setSearch] = useState('');
    const readyCount = useMemo(
        () => pickableSOs.filter((so: any) => num(so.cartons_ready) > 0).length,
        [pickableSOs],
    );
    const filtered = useMemo(() => {
        return pickableSOs.filter((so: any) =>
            (!readyOnly || num(so.cartons_ready) > 0) && rowMatches(so, search));
    }, [pickableSOs, readyOnly, search]);
    const { sorted, sort, toggle: toggleSort } = useSortable(filtered, {
        po: (so: any) => so.po_number,
        customer: (so: any) => so.customer_name,
        due: (so: any) => so.days_to_due,
        outstanding: (so: any) => num(so.qty_outstanding),
        ready: (so: any) => num(so.qty_ready),
        coverage: (so: any) => coveragePct(so),
        fulfilment: (so: any) => { const f = fulfilment(so); return f.pct(f.dispatched); },
    });
    return (
        <>
            <div style={xpToolbar()}>
                <button className={XP_BTN} style={xpBtn()} onClick={onRefresh} title="Re-score open orders">
                    <i className="bi bi-arrow-clockwise" style={{ marginRight: 4 }} />Refresh
                </button>
                <SearchField value={search} onChange={setSearch} placeholder="Search SO, customer, item…" width={220} style={{ marginLeft: 6 }} />
                <FilterChipBar
                    style={{ marginLeft: 10 }}
                    value={readyOnly ? 'ready' : 'all'}
                    onChange={v => setReadyOnly(v === 'ready')}
                    options={[
                        { value: 'all', label: 'All orders', count: loading ? undefined : pickableSOs.length,
                          title: 'Every open order with anything outstanding' },
                        { value: 'ready', label: 'Ready to pick', count: loading ? undefined : readyCount,
                          title: 'Hide orders with nothing packed yet — nothing there can be picked today' },
                    ]}
                />
                <span style={{ fontSize: 10, color: '#666', marginLeft: 8, maxWidth: 620, lineHeight: 1.3 }}>
                    Soonest delivery first. &quot;Ready&quot; counts whole cartons already packed and not on
                    another pick list — cartons are suggested oldest-first, and the last one may overshoot
                    since a carton is never split.
                </span>
                <ToolbarCount right>
                    {loading ? <SkeletonValue width={48} /> : `${filtered.length.toLocaleString()} order${filtered.length !== 1 ? 's' : ''}`}
                </ToolbarCount>
                <ExportExcelButton grant="pick_list.export" filename="to-pick" rows={sorted} disabled={!sorted.length} columns={[
                    { label: 'Sales Order', value: so => so.po_number },
                    { label: 'Customer PO Ref', value: so => so.customer_po_ref },
                    { label: 'Customer', value: so => so.customer_name },
                    { label: 'Status', value: so => so.status },
                    { label: 'Due Date', value: so => so.due_date },
                    { label: 'Days to Due', value: so => so.days_to_due },
                    { label: 'Lines Outstanding', value: so => so.lines_outstanding },
                    { label: 'Outstanding', value: so => num(so.qty_outstanding) },
                    { label: 'Ready', value: so => num(so.qty_ready) },
                    { label: 'Unit', value: so => so.base_uom },
                    { label: 'Outstanding (Alt)', value: so => so.qty_outstanding_alt },
                    { label: 'Alt Unit', value: so => so.outstanding_alt_uom },
                    { label: 'Cartons Ready', value: so => so.cartons_ready },
                    { label: 'Coverage %', value: so => coveragePct(so) },
                ]} />
            </div>
            <div style={{ flex: 1, overflowY: 'auto', background: '#fff', minHeight: 0, fontFamily: xpFont }}>
                {loading
                    ? <TableBlockSkeleton cols={9} rows={SKEL_PAGE_ROWS} rowHeight={36} />
                    : sorted.length === 0
                    ? <XPEmptyState icon="bi-inbox" message={search.trim() ? "No orders match your search." : readyOnly ? "No orders ready to pick right now." : "No open sales orders with anything outstanding."} />
                    : (
                        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                            <thead>
                                <tr>
                                    <SortableTh sort={sort} colKey="po" onSort={toggleSort} style={xpTableHeader}>Sales Order</SortableTh>
                                    <SortableTh sort={sort} colKey="customer" onSort={toggleSort} style={xpTableHeader}>Customer</SortableTh>
                                    <th style={xpTableHeader}>Items</th>
                                    <SortableTh sort={sort} colKey="due" onSort={toggleSort} style={xpTableHeader}>Delivery due</SortableTh>
                                    <SortableTh sort={sort} colKey="outstanding" onSort={toggleSort} style={{ ...xpTableHeader, textAlign: 'right' }}>Outstanding</SortableTh>
                                    <SortableTh sort={sort} colKey="ready" onSort={toggleSort} style={{ ...xpTableHeader, textAlign: 'right' }}>Ready</SortableTh>
                                    <SortableTh sort={sort} colKey="coverage" onSort={toggleSort} style={xpTableHeader}
                                        title="Sort — of what this order still owes, how much is packed and waiting">Coverage</SortableTh>
                                    <SortableTh sort={sort} colKey="fulfilment" onSort={toggleSort} style={xpTableHeader}
                                        title="Sort — how much of the whole order is made, packed and shipped">Fulfilment</SortableTh>
                                    <th style={{ ...xpTableHeader, textAlign: 'right' }}></th>
                                </tr>
                            </thead>
                            <tbody>
                                {sorted.map((so: any, idx: number) => {
                                    const chip = dueChip(so.days_to_due);
                                    const ready = num(so.cartons_ready) > 0;
                                    const pct = coveragePct(so);
                                    return (
                                        <tr key={so.id} style={{ ...rowStyle(idx), opacity: ready ? 1 : 0.6 }}>
                                            <td style={{ ...td, fontWeight: 'bold', color: '#00309c' }}>
                                                {so.po_number}
                                                {so.customer_po_ref && (
                                                    <div style={{ fontSize: 9, fontWeight: 'normal', color: '#888' }}>{so.customer_po_ref}</div>
                                                )}
                                            </td>
                                            <td style={td}>
                                                {so.customer_name}
                                                <div style={{ marginTop: 1 }}><StatusChip status={so.status} tint /></div>
                                            </td>
                                            {/* What the order is actually made of. The row's numbers are the
                                                order's total, and two lines of the same item differing only by
                                                shade or size are indistinguishable without this — the picker
                                                would be releasing "235 of something". Chips are the same lot
                                                vocabulary the cartons carry, so ordered identity and packed
                                                identity read alike. */}
                                            <td style={{ ...td, maxWidth: 260 }}>
                                                {(so.lines || []).length === 0
                                                    ? <span style={{ color: '#999' }}>&mdash;</span>
                                                    : (so.lines || []).map((l: any) => (
                                                        <div key={l.sales_order_line_id} style={{ marginBottom: 2 }}>
                                                            <LotChipRow>
                                                                <span style={{ fontFamily: CODE_FONT, color: '#00309c', fontSize: 10 }}
                                                                    title={l.item_name || undefined}>
                                                                    {l.item_code || '—'}
                                                                </span>
                                                                <LotChips batch={l} />
                                                                <span style={{ fontSize: 9, color: num(l.cartons_ready) > 0 ? '#0a3e0a' : '#999' }}>
                                                                    {l.qty_outstanding_alt != null && l.alt_uom && `${num(l.qty_outstanding_alt).toLocaleString()} ${l.alt_uom} · `}
                                                                    {num(l.qty_outstanding).toLocaleString()} {l.item_uom || ''}
                                                                    {' · '}
                                                                    {l.cartons_ready} ctn ready
                                                                </span>
                                                            </LotChipRow>
                                                        </div>
                                                    ))}
                                            </td>
                                            <td style={td}>
                                                <span style={{ borderRadius: CHIP_RADIUS,
                                                    fontSize: 9, fontWeight: 'bold', padding: '0 5px',
                                                    background: chip.bg, border: `1px solid ${chip.border}`, color: chip.fg,
                                                }}>{chip.text}</span>
                                                <div style={{ fontSize: 9, color: '#888', marginTop: 1 }}>
                                                    {so.due_date ? tzDate(so.due_date) : '—'}
                                                </div>
                                            </td>
                                            <td style={{ ...td, textAlign: 'right' }}>
                                                {so.qty_outstanding_alt != null && so.outstanding_alt_uom
                                                    ? <>
                                                        {num(so.qty_outstanding_alt).toLocaleString()} {so.outstanding_alt_uom}
                                                        <div style={{ fontSize: 9, color: '#888' }}>{num(so.qty_outstanding).toLocaleString()} {so.base_uom || ''}</div>
                                                    </>
                                                    : num(so.qty_outstanding).toLocaleString()}
                                                <div style={{ fontSize: 9, color: '#888' }}>
                                                    {so.lines_outstanding} of {so.line_count} line{so.line_count === 1 ? '' : 's'}
                                                </div>
                                            </td>
                                            <td style={{ ...td, textAlign: 'right', color: ready ? '#0a3e0a' : '#999', fontWeight: 'bold' }}>
                                                {num(so.qty_ready).toLocaleString()}
                                                <div style={{ fontSize: 9, fontWeight: 'normal', color: '#888' }}>
                                                    {so.cartons_ready} carton{so.cartons_ready === 1 ? '' : 's'}
                                                </div>
                                            </td>
                                            <td style={td}>
                                                <ProgressBar pct={pct} tone={pct >= 100 ? 'green' : 'blue'} width={70} height={8} label="outside" />
                                            </td>
                                            <td style={td}>{fulfilmentCell(so)}</td>
                                            <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                {so.has_open_pick_list && (
                                                    <span style={{ fontSize: 9, color: '#b8860b', marginRight: 8 }}>open pick list</span>
                                                )}
                                                <button
                                                    style={{ ...xpBtnGreen(), opacity: ready && canManage ? 1 : 0.5, cursor: ready && canManage ? 'pointer' : 'not-allowed' }}
                                                    disabled={!ready || !canManage}
                                                    title={!canManage ? 'You do not have permission to create pick lists'
                                                        : ready ? 'Create a pick list for this order'
                                                        : 'Nothing packed for this order yet — pack cartons first'}
                                                    onClick={() => onPick(so)}
                                                >Pick</button>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    )}
            </div>
        </>
    );
}

/** One swatch + caption under a stacked ProgressBar. The swatch reads its colour
 *  from the bar's own palette (`progressToneColor`), so a segment and its key can
 *  never end up different greens. */
function LegendKey({ tone, label }: { tone: 'green' | 'blue' | 'red' | 'track'; label: string }) {
    return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
            <span style={{
                width: 8, height: 8, borderRadius: 2,
                // 'track' is the unfilled remainder — the bar's own background, which
                // is not a tone at all, so it can't come from the tone table.
                background: tone === 'track' ? '#e9e9e9' : progressToneColor(tone),
                border: '1px solid #7f9db9',
            }} />
            {label}
        </span>
    );
}

/**
 * Preview of what "Pick" would auto-fill, before anything is written. Every
 * carton the server's FIFO suggestion found starts checked — the planner only
 * has to act when something is wrong, most commonly a carton that overshoots
 * what a line still owes (the only box left is bigger than the remaining
 * order, e.g. extra packed for tolerance/reject allowance) and should stay in
 * stock rather than ship early.
 */
function PickListSuggestionModal({ so, groups, loading, creating, itemById, canSplit, onSplit, onClose, onConfirm }: any) {
    const [checked, setChecked] = useState<Record<string, boolean>>({});
    // Which carton row is open for splitting, and the typed piece. One at a time:
    // the planner splits the one box that overshoots, not a form full of them.
    const [splitFor, setSplitFor] = useState<string | null>(null);
    const [splitQty, setSplitQty] = useState('');
    const [splitAlt, setSplitAlt] = useState('');
    const [splitting, setSplitting] = useState(false);

    // Seed whenever a fresh suggestion arrives (new SO, a refetch, or a split
    // rewriting one group's cartons). A carton the planner has already ruled on
    // keeps that answer — splitting a box rebuilds `groups`, and a blind re-seed
    // would re-check the remainder the split just took out of the shipment.
    useEffect(() => {
        setChecked(prev => {
            const next: Record<string, boolean> = {};
            (groups || []).forEach((g: any) => (g.cartons || []).forEach((c: any) => {
                const id = String(c.batch_id);
                next[id] = prev[id] ?? true;
            }));
            return next;
        });
    }, [groups]);

    const toggle = (batchId: string) => setChecked(prev => ({ ...prev, [batchId]: !prev[batchId] }));

    // Open the split box on a carton, prefilled with the part that is actually
    // owed: carton qty minus this group's overshoot. That is the answer the
    // planner wanted in the first place — 10 kg ordered, 3+3+3+3 packed, the
    // last box opens at 1.
    const openSplit = (g: any, c: any, overshoot: number) => {
        const suggested = Math.max(0, Math.round((num(c.qty) - Math.max(0, overshoot)) * 10000) / 10000);
        setSplitFor(String(c.batch_id));
        setSplitQty(suggested > 0 && suggested < num(c.qty) ? String(suggested) : '');
        setSplitAlt('');
    };

    const doSplit = async (g: any, c: any) => {
        const qty = num(splitQty);
        if (qty <= 0 || qty >= num(c.qty)) return;
        setSplitting(true);
        try {
            const r = await onSplit(g, c, qty, splitAlt.trim() === '' ? null : num(splitAlt));
            if (r) {
                // The remainder stays in stock — the one thing the seeding effect
                // must not undo. The new piece needs no entry: it is a carton id
                // the effect has never seen, so it seeds checked like any other.
                setChecked(prev => ({ ...prev, [r.parentId]: false }));
                setSplitFor(null);
            }
        } finally {
            setSplitting(false);
        }
    };

    const selectedLines = useMemo(() => {
        const out: any[] = [];
        (groups || []).forEach((g: any) => (g.cartons || []).forEach((c: any) => {
            if (checked[String(c.batch_id)]) {
                out.push({
                    sales_order_line_id: g.sales_order_line_id,
                    item_id: g.item_id,
                    qty_picked: c.qty,
                    source_location_id: c.source_location_id,
                    batch_id: c.batch_id,
                });
            }
        }));
        return out;
    }, [groups, checked]);

    const totalCartons = (groups || []).reduce((s: number, g: any) => s + (g.cartons || []).length, 0);

    return (
        <ModalWrapper
            isOpen
            onClose={onClose}
            title={`Pick Cartons — SO ${so.po_number}`}
            size="lg"
            modeless
            footer={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                    <button className={XP_BTN} style={xpBtn()} onClick={onClose}>Cancel</button>
                    <button
                        className={XP_BTN}
                        style={{ ...xpBtnGreen(), opacity: selectedLines.length && !creating ? 1 : 0.5, cursor: selectedLines.length && !creating ? 'pointer' : 'not-allowed' }}
                        disabled={!selectedLines.length || creating}
                        onClick={() => onConfirm(selectedLines)}
                    >
                        {creating ? 'Creating...' : `Create Pick List (${selectedLines.length} carton${selectedLines.length === 1 ? '' : 's'})`}
                    </button>
                </div>
            }
        >
            <div style={{ fontFamily: xpFont }}>
                <div style={{ fontSize: 10, color: '#666', marginBottom: 8, lineHeight: 1.3 }}>
                    Every ready carton is pre-checked, oldest first. Uncheck one to leave it in stock — useful
                    when the only carton left overshoots what&apos;s still owed on a line (e.g. extra packed
                    for tolerance or an overestimated reject rate).
                </div>
                {loading ? (
                    <div style={{ fontSize: 11, color: '#888', padding: 12 }}>Scoring available cartons...</div>
                ) : totalCartons === 0 ? (
                    <XPEmptyState icon="bi-inbox" message="Nothing packed and available for this order." />
                ) : (
                    (groups || []).filter((g: any) => (g.cartons || []).length > 0).map((g: any) => {
                        const it = itemById[String(g.item_id)];
                        const uom = it?.uom || g.item_uom || '';
                        const sel = (g.cartons || []).filter((c: any) => checked[String(c.batch_id)]);
                        const selectedQty = sel.reduce((s: number, c: any) => s + num(c.qty), 0);
                        const over = selectedQty > num(g.remaining_qty) + 1e-6;
                        // A selected total in the alt unit is only reported when EVERY
                        // checked carton's count can be stated in the unit this line is
                        // sold in — the server restates each box (`alt_qty_line`: a 1 Gross
                        // @ 144 yd box on a Pic @ 36 yd line is 4 Pic) and sends null when
                        // nothing bridges the units; the kilos beside it are the whole
                        // truth either way.
                        const altUom = g.alt_uom || '';
                        const selectedAlt = altUom && sel.length
                            && sel.every((c: any) => c.alt_qty_line != null)
                            ? Math.round(sel.reduce((s: number, c: any) => s + num(c.alt_qty_line), 0) * 100) / 100
                            : null;

                        // --- Coverage bar ------------------------------------------------
                        // Measured against what the CUSTOMER ordered, in the unit they
                        // ordered it in — an order for 2880 Pcs is owed 2880 Pcs whatever
                        // it weighs, so a kilo-denominated bar answers a question nobody
                        // asked. Lines with no alt unit fall back to the stock UoM rather
                        // than lose the bar.
                        const onAlt = !!altUom && g.ordered_alt != null && g.remaining_alt != null;
                        const barUom = onAlt ? altUom : uom;
                        const target = onAlt ? num(g.ordered_alt) : num(g.ordered_qty);
                        const stillOwed = onAlt ? num(g.remaining_alt) : num(g.remaining_qty);
                        // Already committed on earlier (non-cancelled) pick lists — the
                        // subtraction `remaining` is already built from, not a second rule.
                        const covered = Math.max(0, target - stillOwed);
                        // What this pick would add on top. Null when the bar is in the alt
                        // unit but the checked cartons can't be counted in it (uncounted
                        // box, or one packed in a different unit): a projection nobody can
                        // stand behind is worse than no projection, so the segment is
                        // dropped and the legend says why.
                        const projected = onAlt ? selectedAlt : selectedQty;
                        const barOver = projected != null && covered + projected > target + 1e-6;
                        const coveredPct = target > 0 ? (covered / target) * 100 : 0;
                        const projPct = target > 0 && projected != null ? (projected / target) * 100 : 0;
                        const shortfall = Math.max(0, target - covered - (projected || 0));
                        return (
                            <div key={g.sales_order_line_id} style={{ marginBottom: 12, border: '1px solid #c8c4b8' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, background: '#f5f4ef', padding: '4px 8px', fontSize: 11 }}>
                                    <span style={{ fontWeight: 'bold' }}>
                                        {it?.code || g.item_code}
                                        <span style={{ fontWeight: 'normal', color: '#888', marginLeft: 6 }}>{it?.name || g.item_name}</span>
                                        {/* What the LINE ordered. The cartons below carry their own chips —
                                            they are what is physically in each box, and the two can differ. */}
                                        <LotChipRow style={{ display: 'inline-flex', marginLeft: 6, verticalAlign: 'middle' }}>
                                            <LotChips batch={g} />
                                        </LotChipRow>
                                    </span>
                                    <span style={{ whiteSpace: 'nowrap' }}>
                                        Remaining <b>{num(g.remaining_qty).toLocaleString()}</b> {uom}
                                        {altUom && g.remaining_alt != null && (
                                            <span style={{ color: '#888' }}> ({num(g.remaining_alt).toLocaleString()} {altUom})</span>
                                        )}
                                        {' · '}
                                        <span style={{ color: over ? '#a00000' : '#0a3e0a', fontWeight: 'bold' }}>
                                            selected {selectedQty.toLocaleString()} {uom}
                                            {selectedAlt != null && ` (${selectedAlt.toLocaleString()} ${altUom})`}
                                        </span>
                                        {over && <span style={{ color: '#a00000' }}> (overshoots)</span>}
                                    </span>
                                </div>
                                {target > 0 && (
                                    <div style={{ padding: '5px 8px 6px', borderBottom: '1px solid #e4e0d4', background: '#fbfaf6' }}>
                                        <ProgressBar
                                            pct={coveredPct}
                                            tone="green"
                                            secondaryPct={projPct}
                                            secondaryTone={barOver ? 'red' : 'blue'}
                                            height={11}
                                            title={
                                                `Ordered ${target.toLocaleString()} ${barUom}\n`
                                                + `Already picked ${covered.toLocaleString()} ${barUom}\n`
                                                + (projected != null
                                                    ? `This pick would add ${projected.toLocaleString()} ${barUom}\n`
                                                    : 'This pick cannot be counted in this unit\n')
                                                + `Still owed after it: ${shortfall.toLocaleString()} ${barUom}`
                                            }
                                        />
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, fontSize: 9, color: '#666', marginTop: 3 }}>
                                            <LegendKey tone="green" label={`picked ${covered.toLocaleString()}`} />
                                            {projected != null
                                                ? <LegendKey tone={barOver ? 'red' : 'blue'} label={`this pick ${projected.toLocaleString()}`} />
                                                : <span style={{ fontStyle: 'italic' }}>this pick not countable in {barUom}</span>}
                                            <LegendKey tone="track" label={`still owed ${shortfall.toLocaleString()}`} />
                                            <span style={{ marginLeft: 'auto' }}>
                                                target <b>{target.toLocaleString()} {barUom}</b>
                                                {!onAlt && <span style={{ fontStyle: 'italic' }}> (no selling unit on this line)</span>}
                                            </span>
                                        </div>
                                    </div>
                                )}
                                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                                    <tbody>
                                        {(g.cartons || []).map((c: any) => {
                                            const open = splitFor === String(c.batch_id);
                                            const pieceQty = num(splitQty);
                                            const pieceBad = pieceQty <= 0 || pieceQty >= num(c.qty);
                                            return (
                                            <React.Fragment key={c.batch_id}>
                                            <tr>
                                                <td style={{ ...td, width: LV_CHECK_COL_W }}>
                                                    <input type="checkbox" checked={!!checked[String(c.batch_id)]} onChange={() => toggle(String(c.batch_id))} />
                                                </td>
                                                <td style={{ ...td, color: '#00309c' }}>
                                                    <LotChipRow>
                                                        <span style={{ fontFamily: CODE_FONT }}>
                                                            {c.batch_number}{c.package_no ? ` · #${c.package_no}` : ''}
                                                        </span>
                                                        {/* Size off the carton's own Batch row, shade/combo off its
                                                            stock key — the box's identity, not the order's. */}
                                                        <LotChips batch={c} />
                                                    </LotChipRow>
                                                </td>
                                                <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                                                    {num(c.qty).toLocaleString()}
                                                    <span style={{ color: '#888', marginLeft: 3 }}>{uom}</span>
                                                    {c.alt_qty != null && c.alt_uom && (
                                                        <span style={{ color: '#888' }}>
                                                            {' · '}{num(c.alt_qty).toLocaleString()} {c.alt_uom}{altPerUnit(c.alt_factor, c.alt_factor_uom)}
                                                        </span>
                                                    )}
                                                </td>
                                                {/* Split is offered on every carton, not only the overshooting one:
                                                    which box gets broken down is a floor judgement. The overshoot
                                                    only decides what the form opens prefilled with. */}
                                                <td style={{ ...td, width: 28, textAlign: 'right' }}>
                                                    {canSplit && (
                                                        <XPActionButton
                                                            icon="bi-scissors"
                                                            tone={open ? 'primary' : 'neutral'}
                                                            title="Split this box: ship part of it, leave the rest in the finished-goods store"
                                                            onClick={() => open ? setSplitFor(null) : openSplit(g, c, selectedQty - num(g.remaining_qty))}
                                                        />
                                                    )}
                                                </td>
                                            </tr>
                                            {open && (
                                                <tr>
                                                    <td colSpan={4} style={{ ...td, background: '#f5f4ef' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11 }}>
                                                            <span>Ship from this box</span>
                                                            <input
                                                                autoFocus type="number" step="any" min="0" max={num(c.qty)}
                                                                value={splitQty} onChange={e => setSplitQty(e.target.value)}
                                                                style={{ ...xpInput, width: 80, textAlign: 'right' }}
                                                            />
                                                            <span style={{ color: '#888' }}>{uom}</span>
                                                            {c.alt_qty != null && c.alt_uom && (
                                                                <>
                                                                    {/* The packed COUNT of the new box. Blank prorates by
                                                                        weight, which is a guess on goods sold by the piece
                                                                        — the packer knows how many went in. */}
                                                                    <input
                                                                        type="number" step="any" min="0" max={num(c.alt_qty)}
                                                                        value={splitAlt} onChange={e => setSplitAlt(e.target.value)}
                                                                        placeholder="pro-rata"
                                                                        style={{ ...xpInput, width: 74, textAlign: 'right' }}
                                                                    />
                                                                    <span style={{ color: '#888' }}>{c.alt_uom}</span>
                                                                </>
                                                            )}
                                                            <span style={{ color: '#666' }}>
                                                                leaves <b>{pieceBad ? '—' : (num(c.qty) - pieceQty).toLocaleString()}</b> {uom} in stock
                                                            </span>
                                                            <button
                                                                className={XP_BTN}
                                                                style={{ ...xpBtnGreen(), opacity: pieceBad || splitting ? 0.5 : 1 }}
                                                                disabled={pieceBad || splitting}
                                                                onClick={() => doSplit(g, c)}
                                                            >
                                                                {splitting ? 'Splitting...' : 'Split'}
                                                            </button>
                                                            <button className={XP_BTN} style={xpBtn()} disabled={splitting} onClick={() => setSplitFor(null)}>Cancel</button>
                                                        </div>
                                                        <div style={{ fontSize: 9, color: '#888', marginTop: 3 }}>
                                                            The piece becomes its own carton (own label and box number) and is picked; the rest
                                                            keeps this box and stays in the finished-goods store for a later order.
                                                        </div>
                                                    </td>
                                                </tr>
                                            )}
                                            </React.Fragment>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        );
                    })
                )}
            </div>
        </ModalWrapper>
    );
}

// ── editor ───────────────────────────────────────────────────────────────────
function PickListEditor({ pl: initialPl, itemById, locPickerTreeOptions, authFetch, onClose, onSaved, showToast }: any) {
    const { hasPermission, currentUser } = useUser();
    const canManage = hasPermission('pick_list.edit');

    // Lines are server-owned here: scanning mutates them on the backend and the
    // response replaces the local copy. Only header fields and bulk-line qty are
    // edited client-side, which keeps the scan (the source of pick truth) from
    // ever racing an unsaved local edit.
    const [pl, setPl] = useState<any>(initialPl);
    const readOnly = pl.status === 'DISPATCHED' || pl.status === 'CANCELLED' || !canManage;
    // Confirming a carton is POST /scan (pick_list.scan) — a picker may hold it without edit.
    const canScan = pl.status !== 'DISPATCHED' && pl.status !== 'CANCELLED' && hasPermission('pick_list.scan');

    const [so, setSo] = useState<any | null>(null);
    const [soLoading, setSoLoading] = useState(true);
    const [remainingMap, setRemainingMap] = useState<Record<string, number>>({});
    const [remainingAltMap, setRemainingAltMap] = useState<Record<string, number>>({});
    const soLines: any[] = so?.lines || [];

    const [lines, setLines] = useState<any[]>(() => (initialPl.lines || []).map((l: any) => ({ ...l })));
    const [sourceLoc, setSourceLoc] = useState<string>(initialPl.source_location_id || '');
    const [qcPassed, setQcPassed] = useState<boolean>(!!initialPl.qc_passed);
    const [qcInspector, setQcInspector] = useState<string>(initialPl.qc_inspector || '');
    const [notes, setNotes] = useState<string>(initialPl.notes || '');
    const [saving, setSaving] = useState(false);
    const [scanCode, setScanCode] = useState('');
    // Where scanned cartons are taken (e.g. the loading deck); empty = they stay put.
    const [scanTarget, setScanTarget] = useState('');
    const [scanning, setScanning] = useState(false);
    const [showOtherLines, setShowOtherLines] = useState(false);
    const scanRef = useRef<HTMLInputElement | null>(null);

    // The QC inspector is whoever is at the screen, so it is prefilled rather
    // than typed — a free-text gate field collected blanks and initials. Runs
    // off an effect because `currentUser` is not resolved at first render, and
    // once only: a name already on the row wins, and clearing the field must
    // stay cleared rather than be refilled out from under the user.
    const prefilledInspector = useRef(false);
    useEffect(() => {
        if (prefilledInspector.current || readOnly) return;
        if (initialPl.qc_inspector) { prefilledInspector.current = true; return; }
        if (currentUser?.username) {
            setQcInspector(currentUser.username);
            prefilledInspector.current = true;
        }
    }, [readOnly, currentUser, initialPl.qc_inspector]);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            setSoLoading(true);
            const soRes = await authFetch(`${API_BASE}/sales-orders/${initialPl.sales_order_id}`);
            const soData = soRes.ok ? await soRes.json() : null;
            if (cancelled) return;
            setSo(soData);
            setSoLoading(false);

            const [remRes, remAltRes] = await Promise.all([
                authFetch(`${API_BASE}/pick-lists/${initialPl.id}/remaining`),
                authFetch(`${API_BASE}/pick-lists/${initialPl.id}/remaining?alt=true`),
            ]);
            if (cancelled) return;
            if (remRes && remRes.ok) setRemainingMap(await remRes.json());
            if (remAltRes && remAltRes.ok) setRemainingAltMap(await remAltRes.json());
        })();
        return () => { cancelled = true; };
    }, [initialPl.sales_order_id, initialPl.id, authFetch]);

    // Re-focus once the box is re-enabled after a scan — focusing in scan()'s
    // finally ran while it was still disabled, so every scan after the first
    // went nowhere.
    useEffect(() => { if (canScan && !scanning) scanRef.current?.focus(); }, [canScan, scanning]);

    const applyServer = (fresh: any) => {
        setPl(fresh);
        setLines((fresh.lines || []).map((l: any) => ({ ...l })));
    };

    const buildPayload = () => ({
        source_location_id: sourceLoc || null,
        qc_passed: qcPassed, qc_inspector: qcInspector || null,
        notes: notes || null,
        lines: lines.map(l => ({
            sales_order_line_id: l.sales_order_line_id,
            item_id: l.item_id,
            qty_picked: num(l.qty_picked),
            source_location_id: l.source_location_id || null,
            batch_id: l.batch_id || null,
        })),
    });

    const save = async () => {
        setSaving(true);
        try {
            const res = await authFetch(`${API_BASE}/pick-lists/${pl.id}`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(buildPayload()),
            });
            if (res.ok) { applyServer(await res.json()); showToast('Saved', 'success'); await onSaved(); return true; }
            const e = await res.json().catch(() => ({})); showToast(`Error: ${e.detail || 'save failed'}`, 'danger'); return false;
        } finally { setSaving(false); }
    };

    // Rebuilding lines on PUT drops picked_at, so scan BEFORE saving header edits
    // is the safe order — hence the scan box posts straight through and never
    // piggybacks the local payload.
    const scan = async (code: string) => {
        const trimmed = code.trim();
        if (!trimmed) return;
        setScanning(true);
        try {
            const res = await authFetch(`${API_BASE}/pick-lists/${pl.id}/scan`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: trimmed, target_location_id: scanTarget || null }),
            });
            if (res.ok) {
                applyServer(await res.json());
                setScanCode('');
                showToast(`${trimmed} confirmed${scanTarget ? ' and moved' : ''}`, 'success');
            } else {
                const e = await res.json().catch(() => ({}));
                showToast(`${e.detail || 'Scan failed'}`, 'danger');
            }
        } finally { setScanning(false); }
    };

    const removeLine = (idx: number) => setLines(prev => prev.filter((_, i) => i !== idx));
    const setLineQty = (idx: number, v: any) => setLines(prev => prev.map((l, i) => i === idx ? { ...l, qty_picked: v } : l));
    const setLineLoc = (idx: number, v: any) => setLines(prev => prev.map((l, i) => i === idx ? { ...l, source_location_id: v } : l));

    const linesBySoLine = useMemo(() => {
        const m: Record<string, any[]> = {};
        lines.forEach((l, idx) => {
            const k = String(l.sales_order_line_id);
            (m[k] = m[k] || []).push({ ...l, __idx: idx });
        });
        return m;
    }, [lines]);

    // The table is keyed on SO lines, not pick-list lines, because the picker may
    // scan a carton this list never suggested and the row has to exist to hold it.
    // But an order line nothing on this list covers is not part of THIS document —
    // shown by default it filled a shipped pick list with red "No packed cartons
    // available" rows describing items that were simply never on it. Folded away
    // instead, with the count kept visible so a part-shipment is still legible.
    // The guard matters: a list whose suggestion found nothing has no covered line
    // at all, and hiding every row would leave an empty table with no explanation.
    const coveredSoLines = soLines.filter((sl: any) => (linesBySoLine[String(sl.id)] || []).length > 0);
    const otherSoLines = soLines.filter((sl: any) => (linesBySoLine[String(sl.id)] || []).length === 0);
    const visibleSoLines = (showOtherLines || coveredSoLines.length === 0) ? soLines : coveredSoLines;

    const cartonLines = lines.filter(l => l.batch_id);
    const scannedCount = cartonLines.filter(l => l.picked_at).length;

    const sectionTitle: React.CSSProperties = { fontSize: 11, fontWeight: 'bold', color: '#00309c', margin: '14px 0 6px', borderBottom: '1px solid #c8c4b8', paddingBottom: 3 };

    return (
        <ModalWrapper
            isOpen
            onClose={onClose}
            title={`Pick List ${pl.code} — SO ${pl.sales_order_code || so?.po_number || ''}`}
            size="xxl"
            modeless
            footer={
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                    <button className={XP_BTN} style={xpBtn()} onClick={onClose}>Close</button>
                    <div style={{ display: 'flex', gap: 6 }}>
                        {!readOnly && <button className={XP_BTN} style={xpBtnGreen()} disabled={saving} onClick={save}>{saving ? 'Saving...' : 'Save'}</button>}
                    </div>
                </div>
            }
        >
            <div style={{ fontFamily: xpFont }}>
                {readOnly && (
                    <div style={{ background: '#eef7ee', border: '1px solid #2d7a2d', color: '#0a3e0a', padding: '5px 10px', fontSize: 11, marginBottom: 10 }}>
                        This pick list is {pl.status} and read-only.
                    </div>
                )}

                {/* Header fields */}
                <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
                    <div style={{ minWidth: 200 }}>
                        <label style={xpLabel}>Default ship-from warehouse</label>
                        <TreeSelect options={locPickerTreeOptions} value={sourceLoc} onChange={setSourceLoc} disabled={readOnly} allowEmpty emptyLabel="— select —" size="sm" style={{ width: '100%' }} />
                    </div>
                    {/* Delivery-note fields (DN no., carrier, vehicle, driver) are
                        not here: they are loading-deck facts captured on the
                        Dispatch page when this pick list is staged. */}
                </div>

                {/* Scan */}
                {canScan && (
                    <>
                        <div style={sectionTitle}>Scan Cartons</div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <input
                                ref={scanRef}
                                style={{ ...xpInput, width: 260 }}
                                placeholder="Scan or type carton number (PU-…)"
                                value={scanCode}
                                disabled={scanning}
                                onChange={e => setScanCode(e.target.value)}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); scan(scanCode); } }}
                            />
                            <button className={XP_BTN} style={xpBtn()} disabled={scanning || !scanCode.trim()} onClick={() => scan(scanCode)}>
                                {scanning ? 'Scanning...' : 'Confirm'}
                            </button>
                            <span style={{ fontSize: 10, color: scannedCount === cartonLines.length && cartonLines.length > 0 ? '#0a3e0a' : '#c77800' }}>
                                {scannedCount}/{cartonLines.length} cartons scanned
                            </span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                            <label style={{ ...xpLabel, margin: 0 }}>Move scanned cartons to</label>
                            <TreeSelect options={locPickerTreeOptions} value={scanTarget} onChange={setScanTarget} allowEmpty emptyLabel="— leave where they are —" size="sm" style={{ width: 260 }} />
                        </div>
                        <div style={{ fontSize: 10, color: '#666', marginTop: 4 }}>
                            Scanning a carton that was not suggested adds it, as long as the order includes that item.
                        </div>
                    </>
                )}

                {/* Lines */}
                <div style={sectionTitle}>Cartons to Pick</div>
                <table style={{ width: '100%', borderCollapse: 'collapse', background: '#fff', border: '1px solid #c8c4b8' }}>
                    <thead>
                        <tr>
                            <th style={{ ...xpTableHeader, width: LV_CHECK_COL_W }} />
                            <th style={xpTableHeader}>Item / Carton</th>
                            <th style={{ ...xpTableHeader, width: 50, textAlign: 'center' }}>#</th>
                            <th style={xpTableHeader}>Contents</th>
                            <th style={{ ...xpTableHeader, textAlign: 'right' }}>Ordered</th>
                            <th style={{ ...xpTableHeader, textAlign: 'right' }}>Remaining</th>
                            <th style={{ ...xpTableHeader, width: 110, textAlign: 'right' }}>Qty</th>
                            <th style={{ ...xpTableHeader, width: 160 }}>Pick-from</th>
                            <th style={{ ...xpTableHeader, width: 110 }}>Scanned</th>
                            <th style={{ ...xpTableHeader, width: 34 }}></th>
                        </tr>
                    </thead>
                    <tbody>
                        {soLoading && (
                            <tr><td colSpan={10} style={{ ...td, textAlign: 'center', color: '#999' }}>Loading order lines...</td></tr>
                        )}
                        {visibleSoLines.map((sl: any) => {
                            const it = itemById[String(sl.item_id)];
                            const rows = linesBySoLine[String(sl.id)] || [];
                            // Ordered qty in the item's STOCK UOM. `sl.qty` is not it —
                            // the SO form authors every quantity as yards (see
                            // so_fulfilment_service.ordered_qty_in_stock_uom), while
                            // `rem` and `totalPicked` below are in kg/pcs, so showing
                            // the raw figure put three units in one row: "10,000 kg
                            // ordered / 10 remaining / 11 picked". Null = the item is
                            // stocked by weight with no g/y on its master, which is
                            // unknowable rather than zero — an em dash, never yards.
                            const ordered = sl.qty_ordered_base != null ? num(sl.qty_ordered_base) : null;
                            // Server returns 0.0 for an underivable line on purpose
                            // ("seed nothing rather than guess"), so a missing entry
                            // means the fetch has not landed — not that everything is
                            // outstanding. Falling back to `sl.qty` here reintroduced
                            // exactly the yard figure that rule exists to keep out.
                            const remRaw = remainingMap[String(sl.id)];
                            const rem = remRaw != null ? num(remRaw) : ordered;
                            const totalPicked = rows.reduce((s: number, r: any) => s + num(r.qty_picked), 0);
                            // Ordered, remaining, the group total and every carton below are
                            // all in the item's stock UoM (see qty_ordered_base above), so the
                            // unit is written once and stamped on all four. Ordered carried it
                            // alone, which left the neighbouring figures reading as a bare
                            // count of something.
                            const lineUom = sl.base_uom || it?.uom || '';
                            // The customer orders and is owed in the line's alt unit (Gross,
                            // Pcs), so read the row in it when the SO line has one; kilos
                            // stay as the carton's secondary figure. The picked total only
                            // switches when every carton counted in that same unit — a bulk
                            // line or a box packed without a count can't be summed into it.
                            const altUom = sl.alt_uom || '';
                            const onAlt = !!altUom && sl.qty_ordered_alt != null;
                            const orderedAlt = onAlt ? num(sl.qty_ordered_alt) : null;
                            const remAltRaw = remainingAltMap[String(sl.id)];
                            const remAlt = onAlt ? (remAltRaw != null ? num(remAltRaw) : orderedAlt) : null;
                            const pickedOnAlt = onAlt && rows.length > 0
                                && rows.every((r: any) => r.alt_qty_line != null);
                            const totalPickedAlt = pickedOnAlt
                                ? Math.round(rows.reduce((s: number, r: any) => s + num(r.alt_qty_line), 0) * 100) / 100 : null;
                            return (
                                <React.Fragment key={sl.id}>
                                    <tr style={{ background: '#f5f4ef' }}>
                                        <td style={td} />
                                        <td style={{ ...td, fontWeight: 'bold' }}>
                                            {it?.name || sl.item_name || sl.item_id}
                                            <span style={{ fontSize: 9, color: '#888', marginLeft: 6 }}>{it?.code || sl.item_code}</span>
                                        </td>
                                        <td style={td} />
                                        <td style={td} />
                                        <td style={{ ...td, textAlign: 'right' }}>
                                            {orderedAlt !== null
                                                ? <span title={ordered !== null ? `${ordered.toLocaleString()} ${lineUom}` : undefined}>{orderedAlt.toLocaleString()} {altUom}</span>
                                                : ordered !== null
                                                ? `${ordered.toLocaleString()} ${lineUom}`
                                                : <span style={{ color: '#999' }} title="This item is stocked by weight but carries no g/y or g/m on its master, so the ordered yards cannot be restated in it">&mdash;</span>}
                                        </td>
                                        <td style={{ ...td, textAlign: 'right', color: (remAlt ?? rem) !== null && (remAlt ?? rem)! > 0 ? '#0a3e0a' : '#999' }}>
                                            {remAlt !== null
                                                ? <span title={rem !== null ? `${rem.toLocaleString()} ${lineUom}` : undefined}>{remAlt.toLocaleString()} <span style={{ color: '#888' }}>{altUom}</span></span>
                                                : rem !== null
                                                ? <>{rem.toLocaleString()} <span style={{ color: '#888' }}>{lineUom}</span></>
                                                : <span>&mdash;</span>}
                                        </td>
                                        <td style={{ ...td, textAlign: 'right', fontWeight: 'bold' }}
                                            title={totalPickedAlt !== null ? `${totalPicked.toLocaleString()} ${lineUom}` : undefined}>
                                            {totalPickedAlt !== null
                                                ? <>{totalPickedAlt.toLocaleString()} <span style={{ color: '#888', fontWeight: 'normal' }}>{altUom}</span></>
                                                : <>{totalPicked.toLocaleString()} <span style={{ color: '#888', fontWeight: 'normal' }}>{lineUom}</span></>}
                                        </td>
                                        <td style={td} colSpan={3}>
                                            {rows.length === 0 && <span style={{ fontSize: 10, color: '#c00' }}>No packed cartons available</span>}
                                        </td>
                                    </tr>
                                    {rows.map((r: any) => (
                                        <tr key={r.id || r.__idx}>
                                            {/* Manual fallback for a scanner-less floor or a damaged label —
                                                ticking confirms the same carton scanning would, via its known
                                                batch number. No unpick: once confirmed, only removing the line
                                                undoes it. Bulk (uncartonised) lines have nothing to confirm.

                                                A confirmed carton shows a green check, NOT a checked-and-
                                                disabled box: a greyed tick is the browser's "you may not have
                                                this" and read as the pick having been refused, which is the
                                                opposite of what it means. Greying is kept only for a pending
                                                box during an in-flight scan, where unavailable is the truth. */}
                                            {!r.batch_id ? (
                                                <td style={td} />
                                            ) : r.picked_at ? (
                                                <td style={{ ...td, width: LV_CHECK_COL_W, textAlign: 'center', color: '#0a3e0a' }}
                                                    title={`Carton ${r.batch_number} confirmed${r.picked_by ? ` by ${r.picked_by}` : ''} — remove the line to undo`}>
                                                    <i className="bi bi-check-lg" />
                                                </td>
                                            ) : (
                                                <RowCheckboxCell
                                                    checked={false}
                                                    disabled={!canScan || scanning}
                                                    onChange={() => scan(r.batch_number)}
                                                    label={`carton ${r.batch_number}`}
                                                    tdStyle={td}
                                                />
                                            )}
                                            <td style={{ ...td, paddingLeft: 22 }}>
                                                {r.batch_id
                                                    ? <span style={{ color: '#00309c' }}>{r.batch_number}</span>
                                                    : <span style={{ color: '#888' }}>Bulk (no carton)</span>}
                                            </td>
                                            <td style={{ ...td, textAlign: 'center' }}>{r.package_no ? `#${r.package_no}` : '—'}</td>
                                            {/* What is actually IN this box — size, combo, shade (with its
                                                hex swatch) and any other variant attribute, off the carton's
                                                own stock key rather than off what the line ordered. The two
                                                can differ when a box was packed from a substituted lot, and
                                                the picker holding it is the one person able to catch that.
                                                Its own column rather than a second line under the carton
                                                number: a box can carry four or five attributes, and stacked
                                                under the code they set the row height by how much the packer
                                                happened to record. */}
                                            <td style={td}>
                                                {r.carton_identity && (
                                                    <LotChipRow>
                                                        <LotChips batch={r.carton_identity} />
                                                    </LotChipRow>
                                                )}
                                            </td>
                                            <td style={td} />
                                            <td style={td} />
                                            <td style={{ ...td, textAlign: 'right' }}>
                                                {/* A carton ships whole, so its qty is stock's answer and was
                                                    already un-editable — rendered as a figure rather than a
                                                    greyed input, which showed a number with no unit and invited
                                                    a click that does nothing. Bulk lines keep the real field. */}
                                                {r.batch_id ? (
                                                    <span title="A carton ships whole — its qty comes from stock">
                                                        {r.alt_qty != null && r.alt_uom ? (
                                                            <>
                                                                {num(r.alt_qty).toLocaleString()}
                                                                <span style={{ color: '#888', marginLeft: 3 }}>{r.alt_uom}</span>
                                                                <span style={{ color: '#888', fontSize: 10, marginLeft: 4 }}>
                                                                    ({num(r.qty_picked).toLocaleString()} {lineUom})
                                                                </span>
                                                            </>
                                                        ) : (
                                                            <>
                                                                {num(r.qty_picked).toLocaleString()}
                                                                <span style={{ color: '#888', marginLeft: 3 }}>{lineUom}</span>
                                                            </>
                                                        )}
                                                    </span>
                                                ) : (
                                                    <input type="number" min={0}
                                                        style={{ ...xpInput, width: '100%', textAlign: 'right' }}
                                                        disabled={readOnly}
                                                        value={r.qty_picked ?? ''} onChange={e => setLineQty(r.__idx, e.target.value)} />
                                                )}
                                            </td>
                                            <td style={td}>
                                                <TreeSelect options={locPickerTreeOptions} value={r.source_location_id || ''} onChange={id => setLineLoc(r.__idx, id)} disabled={readOnly || !!r.batch_id} allowEmpty emptyLabel="(default)" size="sm" style={{ width: '100%' }} />
                                            </td>
                                            {/* Scan state as a chip off the shared family palette, not loose
                                                coloured text — it is the column a supervisor scans down before
                                                releasing the list, and green-vs-amber only reads as a state
                                                when it is bounded. A bulk line has no carton to scan, so it
                                                stays plain text: an absence, not a state. */}
                                            <td style={td}>
                                                {!r.batch_id ? (
                                                    <span style={{ fontSize: 10, color: '#bbb' }}>n/a</span>
                                                ) : r.picked_at ? (
                                                    <Chip size="xs" icon="bi-check-lg" tone={statusTint('SCANNED')}
                                                        title={`Scanned by ${r.picked_by || 'an operator'}`}>
                                                        {r.picked_by || 'scanned'}
                                                    </Chip>
                                                ) : (
                                                    <Chip size="xs" tone={statusTint('UNSCANNED')}
                                                        title="Not yet scanned — this carton blocks dispatch">
                                                        pending
                                                    </Chip>
                                                )}
                                            </td>
                                            <td style={{ ...td, textAlign: 'center' }}>
                                                {!readOnly && (
                                                    <XPActionButton
                                                        tone="danger"
                                                        icon="bi-x"
                                                        title={r.batch_id
                                                            ? `Remove carton ${r.batch_number} from this pick list`
                                                            : 'Remove this line'}
                                                        onClick={() => removeLine(r.__idx)}
                                                    />
                                                )}
                                            </td>
                                        </tr>
                                    ))}
                                </React.Fragment>
                            );
                        })}
                        {/* The rest of the order. Worth one line rather than nothing: on a
                            part shipment "4 more lines still owed" is the difference between
                            a short pick and a finished one, and scanning an unsuggested
                            carton lands on one of these. Neutral grey, never the red the
                            hidden rows used to shout — not being on this list is normal. */}
                        {!soLoading && coveredSoLines.length > 0 && otherSoLines.length > 0 && (
                            <tr>
                                <td colSpan={10} style={{ ...td, background: '#faf9f5', color: '#666', fontSize: 10 }}>
                                    {otherSoLines.length} other order line{otherSoLines.length === 1 ? '' : 's'} not on this pick list
                                    {' — '}
                                    <a href="#" style={{ color: '#00309c' }}
                                        onClick={e => { e.preventDefault(); setShowOtherLines(v => !v); }}>
                                        {showOtherLines ? 'hide' : 'show'}
                                    </a>
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>

                {/* QC */}
                <div style={sectionTitle}>Quality Control</div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, cursor: readOnly ? 'default' : 'pointer' }}>
                        <input type="checkbox" checked={qcPassed} disabled={readOnly} onChange={e => setQcPassed(e.target.checked)} />
                        QC passed
                    </label>
                    <div>
                        <label style={xpLabel}>Inspector</label>
                        <input style={{ ...xpInput, width: 200 }} disabled={readOnly} value={qcInspector} onChange={e => setQcInspector(e.target.value)} />
                    </div>
                </div>

                <div style={sectionTitle}>Notes</div>
                <textarea style={{ ...xpInput, height: 50, width: '100%', resize: 'vertical' }} disabled={readOnly} value={notes} onChange={e => setNotes(e.target.value)} />
            </div>
        </ModalWrapper>
    );
}

