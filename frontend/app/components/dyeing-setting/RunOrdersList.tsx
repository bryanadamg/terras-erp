'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { xpFont, CODE_FONT, CHIP_RADIUS, colorLabel, CodeChip, StatusChip, StagingIcon, ProgressBar, XPEmptyState, TableSkeleton, useTableSkeletonMetrics, XPActionButton } from '../shared/xpTheme';
import { rowStateBg, ExpandedRowPanel, useSortable, SortableTh, EXPANDER_COL_W } from '@bryanadamg/terras-ui/components/Table';
import { field as xpInputBase, toolbar as xpToolbar } from '@bryanadamg/terras-ui/styles';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import { ExpanderCell, lvThSticky, lvTd, lvZebra, ResizableTable } from '../shared/listViewTheme';
import { SearchField } from '../shared/shellTheme';
import { getChipStyle } from '../manufacturing/WorkOrderPanel';
import VariantChips from '../shared/VariantChips';
import Pager from '../shared/Pager';
import { useData } from '../../context/DataContext';
import { usePaginatedFetch } from '../../context/usePaginatedList';
import { useTimezone } from '../../context/TimezoneContext';
import { isMachineWC } from '../shared/workCenterTree';
import { API_BASE } from '../shared/apiBase';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import ColumnsButton from '../shared/ColumnsButton';

/**
 * The work-order list behind the Dyeing and Setting tabs: one row per WO, grouped by
 * shade on a machine, with the WO's runs rolled up into the row and listed in full when
 * it is expanded. `useRunOrders` holds the state, `RunOrdersList` draws it; each tab
 * supplies the columns, the run table and the actions that are its own.
 */

const PAGE_SIZE = 25;
const STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];

/** One WO's runs, rolled up for its list row. Each tab adds what its columns need. */
export interface RunSummary {
    runs: any[];
    /** The run the floor is on: the first nobody closed, else the last one cut. */
    current: any | null;
    open: any | null;
    closed: number;
}

/** Short date and date-time as these tabs print them; "—" when empty. */
export function useShortDates() {
    const { formatCustom: tzFmt } = useTimezone();
    const fmt = (dt: string | null | undefined, opts: Intl.DateTimeFormatOptions) => {
        if (!dt) return '—';
        try {
            return tzFmt(dt, opts, 'en-GB');
        } catch {
            return dt;
        }
    };
    return {
        fmtDate: (dt: string | null | undefined) => fmt(dt, { dateStyle: 'short' }),
        fmtDateTime: (dt: string | null | undefined) => fmt(dt, { dateStyle: 'short', timeStyle: 'short' }),
    };
}

// One bath / one setup = one shade on one machine, so that pair is the group key.
// Orders with no shade yet (greige, or a lab dip still pending) key on their lab dip
// code so they at least group with each other rather than forming one bucket of
// everything unshaded.
const groupKeyOf = (wo: any) =>
    `${wo.color_code || wo.labdip_variant_code || ''}|${wo.work_center_id || ''}`;

export function useRunOrders<S extends RunSummary>({ centerTypes, runsPath, summarize, sortBy, authFetch }: {
    /** The machines' center types; the first is the one work orders are filtered by. */
    centerTypes: string[];
    /** `dyeing-runs` / `setting-runs`. */
    runsPath: string;
    summarize: (runs: any[]) => S;
    /** Sort keys of the tab's own columns, read off the WO's run summary. */
    sortBy: Record<string, (sum: S) => any>;
    authFetch: (url: string, options?: any) => Promise<Response>;
}) {
    const { workCenters, subscribeLiveEvents } = useData();
    const [filterStatus, setFilterStatus] = useState('');
    const [filterWC, setFilterWC] = useState('');
    const [expandedId, setExpandedId] = useState<string | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());

    // Server-paginated, and the same endpoint the Work Orders page reads — this list
    // is the WO table filtered to one center type, so it must not re-derive its own shape.
    const {
        rows: workOrders, total, loading,
        page, setPage, searchInput, setSearch, refetch,
    } = usePaginatedFetch<any>({
        endpoint: `${API_BASE}/work-orders`,
        authFetch,
        pageSize: PAGE_SIZE,
        // `order_by: 'color'` is what makes grouping possible at all: the list is
        // windowed, so a shade with 30 work orders would otherwise group as 25 on
        // this page and 5 on the next, and a setup applied from the group would
        // silently cover only the loaded half.
        params: { center_type: centerTypes[0], status: filterStatus, work_center_id: filterWC, order_by: 'color' },
    });

    // Lots are staged from the Work Orders screen or a scanner, so the staging box
    // only stays true if this list follows those events.
    useEffect(() => subscribeLiveEvents(['production'], () => refetch()), [subscribeLiveEvents, refetch]);

    // ── Runs for the visible page, in one call ────────────────────────────────
    // Keyed by WO id. Fetched for the whole page rather than per expanded row: the
    // run's figures are list columns here, and a request per row is 25 round trips
    // for a screen the supervisor is scanning, not drilling.
    const [runsByWo, setRunsByWo] = useState<Record<string, any[]>>({});
    const [runsLoading, setRunsLoading] = useState(false);
    const [runsNonce, setRunsNonce] = useState(0);
    const runsGen = useRef(0);
    const woIdsKey = useMemo(() => workOrders.map((w: any) => String(w.id)).join(','), [workOrders]);

    useEffect(() => {
        if (!woIdsKey) { setRunsByWo({}); return; }
        const gen = ++runsGen.current;
        setRunsLoading(true);
        (async () => {
            try {
                const res = await authFetch(`${API_BASE}/${runsPath}?work_order_ids=${encodeURIComponent(woIdsKey)}`);
                if (gen !== runsGen.current) return;
                if (!res.ok) return;
                const data = await res.json();
                const list: any[] = Array.isArray(data) ? data : (data.items ?? []);
                const grouped: Record<string, any[]> = {};
                for (const r of list) {
                    const k = String(r.work_order_id);
                    (grouped[k] ||= []).push(r);
                }
                if (gen !== runsGen.current) return;
                setRunsByWo(grouped);
            } catch {
                /* the rows degrade to "no run recorded" rather than blocking the list */
            } finally {
                if (gen === runsGen.current) setRunsLoading(false);
            }
        })();
    }, [woIdsKey, runsNonce, authFetch, runsPath]);

    const reloadRuns = useCallback(() => setRunsNonce(n => n + 1), []);
    const summaryOf = (wo: any) => summarize(runsByWo[String(wo.id)] || []);

    // ── Machines for the filter ───────────────────────────────────────────────
    const typesKey = centerTypes.join(',');
    const machines = useMemo(() => (workCenters || [])
        .filter((wc: any) => isMachineWC(wc) && typesKey.split(',').includes(String(wc.center_type || '').toUpperCase()))
        .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true })),
        [workCenters, typesKey]);

    // ── Sorting (the loaded page, same as the Work Orders list) ───────────────
    const { sorted, sort, toggle: toggleSort } = useSortable(workOrders, {
        code: (w: any) => w.code || w.name,
        mo: (w: any) => w.root_mo_code || w.mo_code,
        product: (w: any) => w.item_name,
        wc: (w: any) => w.work_center_name,
        done: (w: any) => (w.qty ? (w.qty_completed_total ?? 0) / w.qty : null),
        status: (w: any) => w.status,
        ...Object.fromEntries(Object.entries(sortBy).map(([k, get]) => [k, (w: any) => get(summaryOf(w))])),
    });

    // A selection that outlives the page it was made on would set up a machine from
    // orders nobody can see.
    const clearSelection = useCallback(() => setSelected(new Set()), []);
    useEffect(() => { clearSelection(); }, [page, filterStatus, filterWC, searchInput, clearSelection]);

    return {
        workOrders, sorted, sort, toggleSort, total, loading, page, setPage,
        searchInput, setSearch, filterStatus, setFilterStatus, filterWC, setFilterWC, machines,
        expandedId, setExpandedId, selected, setSelected, clearSelection,
        runsByWo, runsLoading, reloadRuns, summaryOf,
    };
}

export interface RunListColumn {
    label: string;
    /** Key in the hook's `sortBy`. */
    sort?: string;
    width: number | string;
    align?: 'right';
}

const Empty = () => <span style={{ color: '#bbb' }}>—</span>;

// Full cell borders rather than lvTd's single rule — same call the Work Orders
// list makes, and these rows carry the same density of dates and quantities.
const thStyle: React.CSSProperties = lvThSticky({ border: '1px solid #808080' });
export const runTd: React.CSSProperties = { ...lvTd(), border: '1px solid #c0bdb5' };
const tdBase = runTd;

const colHeaderStyle: React.CSSProperties = {
    fontSize: 9, fontWeight: 'bold', textTransform: 'uppercase', color: '#555',
    letterSpacing: 0.5, borderBottom: '1px solid #c0bdb5', paddingBottom: 2, marginBottom: 4, width: '100%',
};

const infoRow = (label: string, val: React.ReactNode) => (
    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 1, fontSize: 9 }}>
        <span style={{ color: '#888' }}>{label}</span>
        <span style={{ fontWeight: 'bold', color: '#222', textAlign: 'right', maxWidth: 170, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{val}</span>
    </div>
);

const mutedNote = (text: string) => <div style={{ color: '#aaa', fontStyle: 'italic', fontSize: 9 }}>{text}</div>;

export default function RunOrdersList<S extends RunSummary>({
    list, tableId, noun, icon, minWidth, machineLabel, allMachines, sharedAs,
    productWidth, machineWidth, columns, cells, runsLabel, runNoun, lastColumn, lastCell,
    groupNote, groupActions, rowActions, detailMachineLabel, closedWord, onCreateRun, createTitle, runsTable,
}: {
    list: ReturnType<typeof useRunOrders<S>>;
    /** Column-layout and skeleton key. */
    tableId: string;
    /** "dyeing" / "setting". */
    noun: string;
    icon: string;
    minWidth: number;
    /** Heading of the work-center column, and how a missing one reads ("No vessel"). */
    machineLabel: string;
    allMachines: string;
    /** What a ticked group shares: "bath" / "setup". */
    sharedAs: string;
    productWidth: string;
    machineWidth: string;
    /** The tab's own columns between the machine and Target / Done, and their cells. */
    columns: RunListColumn[];
    cells: (sum: S) => React.ReactNode;
    /** Runs heading ("Baths") and one run as a [singular, plural] pair. */
    runsLabel: string;
    runNoun: [string, string];
    closedWord: string;
    /** The tab's own column after the runs count, and its cell. */
    lastColumn: RunListColumn;
    lastCell: (sum: S) => React.ReactNode;
    /** Extra text after "n orders on this page". */
    groupNote?: (rows: any[]) => string;
    /** `wos` is the ticked orders of the group, or all of it when none is ticked. */
    groupActions: (wos: any[], ticked: boolean) => React.ReactNode;
    rowActions: (sum: S) => React.ReactNode;
    detailMachineLabel: string;
    /** Omitted when the user may not cut a run. */
    onCreateRun?: (wo: any) => void;
    createTitle: string;
    runsTable: (wo: any, sum: S) => React.ReactNode;
}) {
    const {
        workOrders, sorted, sort, toggleSort, total, loading, page, setPage,
        searchInput, setSearch, filterStatus, setFilterStatus, filterWC, setFilterWC, machines,
        expandedId, setExpandedId, selected, setSelected, runsLoading, summaryOf,
    } = list;
    const { fmtDate, fmtDateTime } = useShortDates();
    const formInput: React.CSSProperties = xpInputBase({ padding: '1px 4px' });

    const listBodyRef = useRef<HTMLTableSectionElement>(null);
    const skel = useTableSkeletonMetrics(tableId, listBodyRef, workOrders.length > 0);

    // Widths and headings come from one list, so the resize grips (which index into the
    // widths) cannot drift from the `<thead>` cells.
    const dataColumns: RunListColumn[] = [
        { label: 'WO', sort: 'code', width: '13%' },
        { label: 'MO', sort: 'mo', width: 170 },
        { label: 'Product', sort: 'product', width: productWidth },
        { label: 'Variant', width: '15%' },
        { label: machineLabel, sort: 'wc', width: machineWidth },
        ...columns,
        { label: 'Target / Done', sort: 'done', width: 86 },
        { label: runsLabel, width: 58 },
        lastColumn,
        { label: 'Status', sort: 'status', width: 140 },   // IN PROGRESS chip + staging box
        { label: '', width: 52, align: 'right' },          // actions
    ];
    const colCount = dataColumns.length + 2;   // + chevron + select

    // Grouping follows the server's own ordering, so it is switched off the moment a
    // column sort re-orders the page — a group header over rows that are no longer
    // contiguous would be a lie.
    const grouped = !sort?.key;

    const toggleSelected = (id: string) => setSelected(prev => {
        const next = new Set(prev);
        next.has(id) ? next.delete(id) : next.add(id);
        return next;
    });

    // ── Expanded row: the supervisory detail ──────────────────────────────────
    const renderDetailPanel = (wo: any, sum: S) => (
        <tr key={`${wo.id}-detail`}>
            <td colSpan={colCount} style={{ padding: 0 }}>
                <ExpandedRowPanel>
                    <div className="phone-stack" style={{
                        display: 'grid', gridTemplateColumns: '270px minmax(0, 1fr)',
                        border: '1px solid #7f9db9',
                        fontFamily: xpFont, fontSize: 10,
                    }}>
                        {/* Order — the chain the runs hang off, so they can be judged
                            against the order they belong to without leaving. */}
                        <div style={{ borderRight: '1px solid #c0bdb5', padding: '6px 8px', background: '#f5f4ef' }}>
                            <div style={colHeaderStyle}>Order</div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2, fontSize: 9 }}>
                                <span style={{ color: '#888' }}>MO</span>
                                <CodeChip code={wo.mo_code} style={{ fontSize: 9 }} />
                            </div>
                            {wo.root_mo_code && wo.root_mo_code !== wo.mo_code && (
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2, fontSize: 9 }}>
                                    <span style={{ color: '#888' }}>Root MO</span>
                                    <CodeChip code={wo.root_mo_code} tier={2} style={{ fontSize: 9 }} />
                                </div>
                            )}
                            {infoRow('Product', wo.item_name || '—')}
                            {wo.color_label && infoRow('Variant', wo.color_label)}
                            {(wo.color_code || wo.labdip_variant_code) && infoRow(
                                'Color',
                                wo.color_code
                                    ? colorLabel(wo.color_code, wo.color_name)
                                    : `${wo.labdip_variant_code} (lab dip pending)`
                            )}
                            {infoRow(detailMachineLabel, wo.work_center_name || '—')}
                            <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                            {infoRow('Target Start', fmtDate(wo.target_start_date))}
                            {infoRow('Target End', fmtDate(wo.target_end_date))}
                            {infoRow('Actual Start', fmtDateTime(wo.actual_start_date))}
                            {infoRow('Actual End', fmtDateTime(wo.actual_end_date))}
                            {infoRow('Created', fmtDateTime(wo.created_at))}
                            <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                            {infoRow('Logged', `${(wo.qty_completed_total ?? 0).toFixed(2)}${wo.qty != null ? ` / ${wo.qty}` : ''}`)}
                            {(wo.qty_rejected_total ?? 0) > 0 && infoRow('Rejected', (wo.qty_rejected_total ?? 0).toFixed(2))}
                            {infoRow(runsLabel, `${sum.runs.length} (${sum.closed} ${closedWord})`)}
                            {wo.notes && (
                                <div style={{ marginTop: 4, padding: '2px 5px', background: '#fffbe6', border: '1px solid #e0d080', fontSize: 9, fontStyle: 'italic', color: '#666' }}>
                                    {wo.notes}
                                </div>
                            )}
                        </div>

                        <div style={{ padding: '6px 8px', background: '#f5f4ef', overflow: 'hidden' }}>
                            <div style={{ ...colHeaderStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                <span>{runsLabel} ({sum.runs.length})</span>
                                {onCreateRun && (
                                    <XPActionButton
                                        tone="success"
                                        icon="bi-plus-lg"
                                        label="Create Run"
                                        title={createTitle}
                                        onClick={() => onCreateRun(wo)}
                                    />
                                )}
                            </div>
                            {runsLoading && !sum.runs.length ? mutedNote('Loading...')
                                : sum.runs.length === 0 ? mutedNote(`No ${runNoun[1]} on this work order.`)
                                : runsTable(wo, sum)}
                        </div>
                    </div>
                </ExpandedRowPanel>
            </td>
        </tr>
    );

    return (
        <>
            {/* Filter bar */}
            <div style={xpToolbar({ padding: '4px 8px', gap: 8 })}>
                <label className="phone-hide" style={{ fontSize: 10, color: '#000', whiteSpace: 'nowrap' }}>Filter:</label>
                <SearchField value={searchInput} onChange={setSearch} placeholder="Search WO / MO..." width={160} />
                <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
                    style={{ ...formInput, width: 110 }}>
                    <option value="">All Statuses</option>
                    {STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                </select>
                <select value={filterWC} onChange={e => setFilterWC(e.target.value)}
                    style={{ ...formInput, width: 150 }}>
                    <option value="">{allMachines}</option>
                    {machines.map((wc: any) => <option key={wc.id} value={wc.id}>{wc.name}</option>)}
                </select>
                {(filterStatus || filterWC || searchInput) && (
                    <button onClick={() => { setFilterStatus(''); setFilterWC(''); setSearch(''); }}
                        style={{ ...formInput, width: 'auto', cursor: 'pointer', height: 20 }}>
                        Clear
                    </button>
                )}
                <ToolbarCount right>
                    {loading ? 'Loading...' : `${total} ${noun} work order${total === 1 ? '' : 's'}`}
                </ToolbarCount>
                <ColumnsButton table={tableId} />
            </div>

            {/* Table */}
            <div className="table-responsive" style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff' }}>
                <ResizableTable data-cols={tableId} defaults={[EXPANDER_COL_W, 26, ...dataColumns.map(c => c.width)]}
                    style={{ width: '100%', minWidth, borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 11, fontFamily: xpFont, background: '#fff' }}
                >
                    <thead>
                        <tr>
                            <th style={{ ...thStyle, width: 22, padding: '3px 4px' }} />
                            <th style={{ ...thStyle, width: 26, padding: '3px 4px' }} />
                            {dataColumns.map((c, i) => (
                                <SortableTh key={`${c.label}-${i}`}
                                    sort={sort} colKey={c.sort || null} onSort={toggleSort}
                                    style={{ ...thStyle, textAlign: c.align ?? 'left' }}>
                                    {c.label}
                                </SortableTh>
                            ))}
                        </tr>
                    </thead>
                    <tbody ref={listBodyRef}>
                        {workOrders.length === 0 && (loading ? (
                            <TableSkeleton rows={SKEL_PAGE_ROWS} cols={skel.cols ?? colCount} tdStyle={tdBase} rowHeight={skel.rowHeight} fillHeight={skel.fillHeight} />
                        ) : (
                            <tr>
                                <td colSpan={colCount} style={{ padding: 0 }}>
                                    <XPEmptyState flat message={`No ${noun} work orders found.`} icon={icon} />
                                </td>
                            </tr>
                        ))}
                        {sorted.map((wo: any, idx: number) => {
                            const id = String(wo.id);
                            const isExpanded = expandedId === id;
                            const sum = summaryOf(wo);
                            const toggleRow = () => setExpandedId(prev => prev === id ? null : id);
                            // The first row of a shade-on-a-machine carries the group header:
                            // the server orders by exactly this pair, so equal keys are
                            // adjacent and one comparison with the row above is enough. The
                            // count is still page-local, and the header says so.
                            const gKey = groupKeyOf(wo);
                            const isGroupHead = grouped && (idx === 0 || groupKeyOf(sorted[idx - 1]) !== gKey);
                            const rowsInGroup = isGroupHead ? sorted.filter((w: any) => groupKeyOf(w) === gKey) : [];
                            const pickedInGroup = rowsInGroup.filter((w: any) => selected.has(String(w.id)));
                            return (
                                <React.Fragment key={id}>
                                    {isGroupHead && (
                                        <tr style={{ background: '#ece9d8' }}>
                                            <td style={{ ...tdBase, padding: '2px 4px', textAlign: 'center' }}>
                                                <input
                                                    type="checkbox"
                                                    title="Select every order in this group that is on this page"
                                                    checked={rowsInGroup.length > 0 && pickedInGroup.length === rowsInGroup.length}
                                                    onChange={() => setSelected(prev => {
                                                        const next = new Set(prev);
                                                        const all = pickedInGroup.length === rowsInGroup.length;
                                                        rowsInGroup.forEach((w: any) => all ? next.delete(String(w.id)) : next.add(String(w.id)));
                                                        return next;
                                                    })}
                                                />
                                            </td>
                                            <td colSpan={colCount - 1} style={{ ...tdBase, padding: '2px 6px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                    <VariantChips
                                                        colorVariant={wo.color_label}
                                                        colorCode={wo.color_code}
                                                        colorName={wo.color_name}
                                                        colorHex={wo.color_hex}
                                                        labdipCode={wo.labdip_variant_code}
                                                    />
                                                    <span style={{ fontWeight: 'bold', color: '#333' }}>
                                                        {wo.work_center_name || `No ${machineLabel.toLowerCase()}`}
                                                    </span>
                                                    <span style={{ color: '#666' }}>
                                                        {rowsInGroup.length} order{rowsInGroup.length === 1 ? '' : 's'} on this page
                                                        {groupNote?.(rowsInGroup)}
                                                    </span>
                                                    <span style={{ marginLeft: 'auto' }} />
                                                    {/* Ticking nothing means "all of it": ticking is for leaving an
                                                        order OUT, which is the rarer act, and making it the
                                                        precondition left the button dead on arrival. */}
                                                    {groupActions(pickedInGroup.length ? pickedInGroup : rowsInGroup, pickedInGroup.length > 0)}
                                                </div>
                                            </td>
                                        </tr>
                                    )}
                                    <tr
                                        style={{
                                            background: isExpanded ? rowStateBg('expanded') : (lvZebra(idx)),
                                            cursor: 'pointer',
                                        }}
                                        onClick={toggleRow}
                                    >
                                        <ExpanderCell expanded={isExpanded} onToggle={toggleRow} tdStyle={tdBase} tdClassName={''} label={`${noun} order detail`} />
                                        <td style={{ ...tdBase, padding: '2px 4px', textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${wo.code || wo.name} for a shared ${sharedAs}`}
                                                checked={selected.has(id)}
                                                onChange={() => toggleSelected(id)}
                                            />
                                        </td>
                                        <td style={{ ...tdBase, overflow: 'hidden' }} title={wo.code || wo.name}>
                                            <CodeChip
                                                code={wo.code || wo.name}
                                                tone="accent"
                                                style={{ fontWeight: 'bold', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}
                                            />
                                        </td>
                                        {/* Root MO — top of the pegging chain, not this WO's own MO. A
                                            shared component MO feeds several roots; the first is shown
                                            and the rest sit behind a +N marker. */}
                                        <td style={{ ...tdBase, overflow: 'hidden' }}>
                                            {wo.root_mo_code ? (
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 3, overflow: 'hidden' }}>
                                                    <CodeChip code={wo.root_mo_code} tier={2} style={{ fontWeight: 'bold', overflow: 'hidden', textOverflow: 'ellipsis' }} />
                                                    {(wo.root_mo_count ?? 0) > 1 && (
                                                        <span
                                                            title={`Shared component — feeds ${wo.root_mo_count} root MOs: ${(wo.root_mo_codes || []).join(', ')}`}
                                                            style={{ borderRadius: CHIP_RADIUS, fontSize: 9, fontWeight: 'bold', color: '#7a5000', background: '#fff3cd', border: '1px solid #b8860b', padding: '0 3px', flexShrink: 0 }}
                                                        >+{(wo.root_mo_count ?? 1) - 1}</span>
                                                    )}
                                                </div>
                                            ) : <Empty />}
                                        </td>
                                        <td style={{ ...tdBase, fontSize: 10, color: '#444', overflow: 'hidden' }} title={wo.item_name || ''}>
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}>{wo.item_name || '—'}</span>
                                        </td>
                                        {/* Colour is the point of these orders, so the variant chips get
                                            their own column rather than the right edge of Product. */}
                                        <td style={{ ...tdBase, fontSize: 10, overflow: 'hidden', whiteSpace: 'normal' }}>
                                            <VariantChips
                                                combo={wo.combo_label}
                                                size={wo.size_label}
                                                colorVariant={wo.color_label}
                                                colorCode={wo.color_code}
                                                colorName={wo.color_name}
                                                colorHex={wo.color_hex}
                                                labdipCode={wo.labdip_variant_code}
                                                style={{ flexWrap: 'wrap', rowGap: 2 }}
                                            />
                                        </td>
                                        {/* The work center the WO was dispatched to. A run's own free-text
                                            `machine_name` is a per-run note — the two are not the same field. */}
                                        <td style={{ ...tdBase, fontSize: 10, overflow: 'hidden' }}>
                                            {wo.work_center_name ? (() => {
                                                const cs = getChipStyle(wo.work_center_type);
                                                return (
                                                    <span style={{
                                                        padding: '1px 5px',
                                                        borderRadius: CHIP_RADIUS,
                                                        border: `1px solid ${cs.borderColor as string}`,
                                                        background: cs.background as string,
                                                        color: cs.color as string,
                                                        whiteSpace: 'nowrap',
                                                        fontSize: 'inherit',
                                                    }}>{wo.work_center_name}</span>
                                                );
                                            })() : <Empty />}
                                        </td>
                                        {cells(sum)}
                                        <td style={{ ...tdBase, fontSize: 10}}>
                                            {wo.qty != null ? (() => {
                                                const done = (wo.qty_completed_total ?? 0) >= wo.qty;
                                                const pct = Math.min(100, ((wo.qty_completed_total ?? 0) / wo.qty) * 100);
                                                return (
                                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1, alignItems: 'flex-end' }}>
                                                        <ProgressBar pct={pct} tone={done ? 'green' : 'blue'} hatched width={72} height={8} />
                                                        <span style={{ fontSize: 9, color: done ? '#007000' : '#555', whiteSpace: 'nowrap' }}>
                                                            {(wo.qty_completed_total ?? 0).toFixed(1)}/{wo.qty}
                                                        </span>
                                                    </div>
                                                );
                                            })() : <Empty />}
                                        </td>
                                        <td style={{ ...tdBase, fontSize: 10, textAlign: 'center', whiteSpace: 'nowrap' }}>
                                            {sum.runs.length === 0
                                                ? <Empty />
                                                : (
                                                    <span
                                                        title={`${sum.runs.length} ${sum.runs.length === 1 ? runNoun[0] : runNoun[1]}, ${sum.closed} ${closedWord}`}
                                                        style={{ fontFamily: CODE_FONT, fontSize: 10, color: sum.open ? '#0058e6' : '#555' }}
                                                    >
                                                        {sum.closed}/{sum.runs.length}
                                                    </span>
                                                )}
                                        </td>
                                        {lastCell(sum)}
                                        <td style={tdBase}>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                                                <StatusChip status={wo.status || 'PENDING'} />
                                                <StagingIcon status={wo.staging_status} />
                                            </div>
                                        </td>
                                        <td style={{ ...tdBase, textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                                            {rowActions(sum)}
                                        </td>
                                    </tr>
                                    {isExpanded && renderDetailPanel(wo, sum)}
                                </React.Fragment>
                            );
                        })}
                    </tbody>
                </ResizableTable>
            </div>

            <Pager page={page} total={total} pageSize={PAGE_SIZE} onPageChange={setPage} hideWhenEmpty />
        </>
    );
}
