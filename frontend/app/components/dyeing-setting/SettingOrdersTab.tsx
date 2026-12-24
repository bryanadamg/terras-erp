'use client';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useData } from '../../context/DataContext';
import { usePaginatedFetch } from '../../context/usePaginatedList';
import { useUser } from '../../context/UserContext';
import { useTimezone } from '../../context/TimezoneContext';
import Pager from '../shared/Pager';
import ModalWrapper from '../shared/ModalWrapper';
import { API_BASE } from '../shared/apiBase';
import { CodeChip, xpFont, CODE_FONT, StatusChip, StagingIcon, XP_BTN, CHIP_RADIUS, colorLabel, ProgressBar, XPEmptyState, TableSkeleton, useTableSkeletonMetrics, XPActionButton } from '../shared/xpTheme';
import { rowStateBg, ExpandedRowPanel, useSortable } from '@bryanadamg/terras-ui/components/Table';
import { field as xpInputBase, toolbar as xpToolbar } from '@bryanadamg/terras-ui/styles';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import { orDash, fmtQtyFixed } from '../shared/format';
import { ExpanderCell, lvThSticky, lvTd, lvZebra, lvSubTable, lvSubTh, lvSubTd, lvSubRow, Dash, lvBtn, lvInput, ResizableTable } from '../shared/listViewTheme';
import { SortableTh, EXPANDER_COL_W as LV_EXPANDER_COL_W } from '@bryanadamg/terras-ui/components/Table';
import { SearchField } from '../shared/shellTheme';
import { getChipStyle } from '../manufacturing/WorkOrderPanel';
import VariantChips from '../shared/VariantChips';
import { isMachineWC } from '../shared/workCenterTree';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import ColumnsButton from '../shared/ColumnsButton';

// ── Fonts ─────────────────────────────────────────────────────────────────────
const modernFont = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

const SO_WO_PAGE_SIZE = 25;
const STATUSES = ['PENDING', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
/** 13 columns: chevron + 11 data + actions. */
const COLS = 14;   // chevron + select + 11 data + actions

// ── Style helpers (theme-aware) ───────────────────────────────────────────────
const xpInput = (): React.CSSProperties => lvInput({ padding: '1px 4px', width: 'auto' });
const xpBtn = (): React.CSSProperties => lvBtn('default', { fontSize: 10, padding: '2px 8px' });
const xpBtnPrimary = (): React.CSSProperties => lvBtn('primary', { fontSize: 10, padding: '2px 8px' });

// ── Types ─────────────────────────────────────────────────────────────────────
interface CreateForm {
    substrate_qty: string;
    machine_name: string;
    temperature_c: string;
    speed_mpm: string;
    width_cm: string;
    overfeed_pct: string;
    operator_name: string;
    notes: string;
    input_batch_id_text: string;
}

interface CompleteForm {
    output_batch_number: string;
    actual_width_cm: string;
    actual_gsm: string;
    actual_shrinkage_pct: string;
}

interface Props {
    items: any[];
    /** Typed rather than bare `Function` so usePaginatedFetch accepts it. */
    authFetch: (url: string, options?: any) => Promise<Response>;
}

const EMPTY_CREATE: CreateForm = {
    substrate_qty: '', machine_name: '', temperature_c: '', speed_mpm: '',
    width_cm: '', overfeed_pct: '', operator_name: '', notes: '', input_batch_id_text: '',
};

const EMPTY_COMPLETE: CompleteForm = {
    output_batch_number: '', actual_width_cm: '', actual_gsm: '', actual_shrinkage_pct: '',
};

const fmtNum = (v: any, decimals = 2) => orDash(v, x => fmtQtyFixed(x, decimals));

/** One WO's setting runs, rolled up for its list row. */
interface RunSummary {
    runs: any[];
    /** The run the floor is on: the first not closed, else the last one cut. */
    current: any | null;
    open: any | null;
    completed: number;
    /** The lot the last completed run put out — this WO's visible output. */
    outputLot: string | null;
}

const EMPTY_SUMMARY: RunSummary = { runs: [], current: null, open: null, completed: 0, outputLot: null };

function summarize(runs: any[]): RunSummary {
    if (!runs.length) return EMPTY_SUMMARY;
    const open = runs.find(r => r.status !== 'COMPLETED' && r.status !== 'CANCELLED') ?? null;
    const done = runs.filter(r => r.status === 'COMPLETED');
    return {
        runs,
        current: open ?? runs[runs.length - 1],
        open,
        completed: done.length,
        outputLot: done.length ? (done[done.length - 1].output_batch_number ?? null) : null,
    };
}

// Column widths for the setting WO grid; order matches the <thead> cells exactly.
const ST_COL_W: (number | string)[] = [
    LV_EXPANDER_COL_W,  // chevron
    26,                 // select
    '13%',              // WO
    170,                // MO
    '15%',              // Product
    '15%',              // Variant
    '11%',              // Machine
    108,                // Setting
    92,                 // Width
    86,                 // Target / Done
    58,                 // Runs
    120,                // Output Lot
    140,                // Status — IN PROGRESS chip + staging box
    52,                 // Actions
];

export default function SettingOrdersTab({ items, authFetch }: Props) {
    const { workCenters, subscribeLiveEvents } = useData();
    const { formatCustom: tzFmt } = useTimezone();
    const { hasPermission } = useUser();
    const canManage = hasPermission('setting_order.edit');
    const canStart = hasPermission('setting_order.start');
    const canComplete = hasPermission('setting_order.stop');

    const formInput: React.CSSProperties = xpInputBase({ padding: '1px 4px' });

    const [filterStatus, setFilterStatus] = useState('');
    const [filterWC, setFilterWC] = useState('');
    const [expandedId, setExpandedId] = useState<string | null>(null);

    const [createWo, setCreateWo] = useState<any | null>(null);
    // The work orders going through one machine at one setting. Non-null puts the
    // run panel in bulk mode (POST /setting-runs/bulk). No bath and so no group id:
    // these share a SETUP, not a vessel — cloth crosses a stenter one piece at a time.
    const [bulkWos, setBulkWos] = useState<any[] | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [showCompleteModal, setShowCompleteModal] = useState<any | null>(null);
    const [createForm, setCreateForm] = useState<CreateForm>(EMPTY_CREATE);
    const [completeForm, setCompleteForm] = useState<CompleteForm>(EMPTY_COMPLETE);
    const [saving, setSaving] = useState(false);
    const [completing, setCompleting] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);

    // ── WOs (server-paginated) ────────────────────────────────────────────────
    // The same endpoint the Work Orders page reads: this list is the WO table
    // filtered to setting, so it must not re-derive its own shape.
    const {
        rows: workOrders, total: woTotal, loading,
        page, setPage, searchInput, setSearch, refetch,
    } = usePaginatedFetch<any>({
        endpoint: `${API_BASE}/work-orders`,
        authFetch,
        pageSize: SO_WO_PAGE_SIZE,
        // `order_by: 'color'` is what makes grouping possible at all: the list is
        // windowed, so a shade with 30 work orders would otherwise group as 25 on
        // this page and 5 on the next, and a setup applied from the group would
        // silently cover only the loaded half.
        params: { center_type: 'SETTING', status: filterStatus, work_center_id: filterWC, order_by: 'color' },
    });

    // Lots are staged from the Work Orders screen or a scanner, so the staging box
    // only stays true if this list follows those events.
    useEffect(() => subscribeLiveEvents(['production'], () => refetch()), [subscribeLiveEvents, refetch]);

    // ── Runs for the visible page, in one call ────────────────────────────────
    // Keyed by WO id. Fetched for the whole page rather than per expanded row: the
    // machine, the setting parameters and the measured output are list columns
    // here, and a request per row is 25 round trips for a screen the supervisor is
    // scanning, not drilling.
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
                const res = await authFetch(`${API_BASE}/setting-runs?work_order_ids=${encodeURIComponent(woIdsKey)}`);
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
    }, [woIdsKey, runsNonce, authFetch]);

    const reloadRuns = useCallback(() => setRunsNonce(n => n + 1), []);

    // ── Setting machines for the filter ───────────────────────────────────────
    const setMachines = useMemo(() => (workCenters || [])
        .filter((wc: any) => isMachineWC(wc) && String(wc.center_type || '').toUpperCase() === 'SETTING')
        .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true })),
        [workCenters]);

    // ── Sorting (the loaded page, same as the Work Orders list) ───────────────
    const { sorted: sortedWOs, sort, toggle: toggleSort } = useSortable(workOrders, {
        code: (w: any) => w.code || w.name,
        mo: (w: any) => w.root_mo_code || w.mo_code,
        product: (w: any) => w.item_name,
        wc: (w: any) => w.work_center_name,
        done: (w: any) => (w.qty ? (w.qty_completed_total ?? 0) / w.qty : null),
        lot: (w: any) => summarize(runsByWo[String(w.id)] || []).outputLot,
        status: (w: any) => w.status,
    });

    // One setup = one shade on one machine, so that pair is the group key. Orders
    // with no shade yet key on their lab dip code so they group with each other
    // rather than forming one bucket of everything unshaded.
    const groupKeyOf = (wo: any) =>
        `${wo.color_code || wo.labdip_variant_code || ''}|${wo.work_center_id || ''}`;

    // Grouping follows the server's own ordering, so it switches off the moment a
    // column sort re-orders the page — a header over rows that are no longer
    // contiguous would be a lie.
    const grouped = !sort?.key;

    const groupRows = useCallback((key: string) =>
        sortedWOs.filter((w: any) => groupKeyOf(w) === key), [sortedWOs]);

    // A selection that outlives its page would set a machine up from orders nobody
    // can see.
    useEffect(() => { setSelected(new Set()); }, [page, filterStatus, filterWC, searchInput]);

    const toggleSelected = (id: string) => setSelected(prev => {
        const next = new Set(prev);
        next.has(id) ? next.delete(id) : next.add(id);
        return next;
    });

    const listBodyRef = useRef<HTMLTableSectionElement>(null);
    const skel = useTableSkeletonMetrics('setting-orders', listBodyRef, workOrders.length > 0);

    // ── Create Run ────────────────────────────────────────────────────────────
    const handleOpenCreateRun = (wo: any) => {
        setCreateWo(wo);
        setBulkWos(null);
        setCreateForm(EMPTY_CREATE);
        setErrorMsg(null);
    };

    /** Set one machine up for several orders at once. */
    const handleOpenBulk = (wos: any[]) => {
        setCreateWo(wos[0]);
        setBulkWos(wos);
        setCreateForm({ ...EMPTY_CREATE, machine_name: wos[0].work_center_name || '' });
        setErrorMsg(null);
    };

    const handleCreateRun = async () => {
        if (!createWo) return;
        setSaving(true);
        setErrorMsg(null);
        try {
            const payload: any = {
                work_order_id: String(createWo.id),
                machine_name: createForm.machine_name.trim() || undefined,
                operator_name: createForm.operator_name.trim() || undefined,
                notes: createForm.notes.trim() || undefined,
                input_batch_id_text: createForm.input_batch_id_text.trim() || undefined,
            };
            // `substrate_qty` is required by the payload schema — fall back to the
            // WO's own qty, the way the dyeing side defaults it server-side.
            payload.substrate_qty = createForm.substrate_qty !== ''
                ? parseFloat(createForm.substrate_qty)
                : (createWo.qty ?? 0);
            if (createForm.temperature_c !== '') payload.temperature_c = parseFloat(createForm.temperature_c);
            if (createForm.speed_mpm !== '') payload.speed_mpm = parseFloat(createForm.speed_mpm);
            if (createForm.width_cm !== '') payload.width_cm = parseFloat(createForm.width_cm);
            if (createForm.overfeed_pct !== '') payload.overfeed_pct = parseFloat(createForm.overfeed_pct);

            if (bulkWos) {
                // Substrate and input lot are per-ORDER, so they are dropped here:
                // the backend defaults each run's load to its own work order's qty.
                delete payload.work_order_id;
                delete payload.substrate_qty;
                delete payload.input_batch_id_text;
                payload.work_order_ids = bulkWos.map(w => String(w.id));
            }
            const res = await authFetch(`${API_BASE}/setting-runs${bulkWos ? '/bulk' : ''}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setErrorMsg(err.detail || 'Failed to create run.');
            } else {
                setCreateWo(null);
                setBulkWos(null);
                setCreateForm(EMPTY_CREATE);
                setSelected(new Set());
                reloadRuns();
            }
        } catch {
            setErrorMsg('Network error creating run.');
        } finally {
            setSaving(false);
        }
    };

    // ── Start Run ─────────────────────────────────────────────────────────────
    const handleStartRun = async (run: any) => {
        try {
            const res = await authFetch(`${API_BASE}/setting-runs/${run.id}/start`, { method: 'POST' });
            if (res.ok) reloadRuns();
        } catch {
            // silent
        }
    };

    // ── Complete Run ──────────────────────────────────────────────────────────
    const handleCompleteRun = async () => {
        if (!showCompleteModal) return;
        if (!completeForm.output_batch_number.trim()) return;
        setCompleting(true);
        setErrorMsg(null);
        try {
            const payload: any = { output_batch_number: completeForm.output_batch_number.trim() };
            if (completeForm.actual_width_cm !== '') payload.actual_width_cm = parseFloat(completeForm.actual_width_cm);
            if (completeForm.actual_gsm !== '') payload.actual_gsm = parseFloat(completeForm.actual_gsm);
            if (completeForm.actual_shrinkage_pct !== '') payload.actual_shrinkage_pct = parseFloat(completeForm.actual_shrinkage_pct);

            const res = await authFetch(`${API_BASE}/setting-runs/${showCompleteModal.id}/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setErrorMsg(err.detail || 'Failed to complete the run.');
            } else {
                setShowCompleteModal(null);
                setCompleteForm(EMPTY_COMPLETE);
                reloadRuns();
            }
        } catch {
            setErrorMsg('Network error completing the run.');
        } finally {
            setCompleting(false);
        }
    };

    const fmtDateTime = (dt: string | null | undefined) => {
        if (!dt) return '—';
        try {
            return tzFmt(dt, { dateStyle: 'short', timeStyle: 'short' } as Intl.DateTimeFormatOptions, 'en-GB');
        } catch {
            return dt;
        }
    };
    const fmtDate = (dt: string | null | undefined) => {
        if (!dt) return '—';
        try {
            return tzFmt(dt, { dateStyle: 'short' } as Intl.DateTimeFormatOptions, 'en-GB');
        } catch {
            return dt;
        }
    };

    // ── Styles ────────────────────────────────────────────────────────────────
    // Full cell borders rather than lvTd's single rule — same call the Work Orders
    // list makes, and these rows carry the same density of numbers.
    const thStyle: React.CSSProperties = lvThSticky({ border: '1px solid #808080' });
    const tdBase: React.CSSProperties = { ...lvTd(), border: '1px solid #c0bdb5' };

    const filterBarStyle: React.CSSProperties = xpToolbar({ padding: '4px 8px', gap: 8 });

    const subTh = lvSubTh();
    const subTd = lvSubTd();

    const labelStyle: React.CSSProperties = {
        fontFamily: xpFont, fontSize: 10, color: '#000', display: 'block', marginBottom: 1,
    };

    const fieldRow = (label: string, field: keyof CreateForm, type = 'text', placeholder?: string) => (
        <div style={{ marginBottom: 6 }}>
            <label style={labelStyle}>{label}</label>
            <input
                type={type}
                style={{ ...xpInput(), width: '100%' }}
                value={createForm[field]}
                placeholder={placeholder}
                onChange={e => setCreateForm(f => ({ ...f, [field]: e.target.value }))}
            />
        </div>
    );

    // ── Expanded row: the supervisory detail ──────────────────────────────────
    const renderDetailPanel = (wo: any, sum: RunSummary) => {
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

        return (
            <tr key={`${wo.id}-detail`}>
                <td colSpan={COLS} style={{ padding: 0 }}>
                    <ExpandedRowPanel>
                        <div style={{
                            display: 'grid', gridTemplateColumns: '270px minmax(0, 1fr)',
                            border: '1px solid #7f9db9',
                            fontFamily: xpFont, fontSize: 10,
                        }}>
                            {/* Order — the chain this run hangs off, so the measured
                                output can be judged against the order it belongs to. */}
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
                                {infoRow('Work Center', wo.work_center_name || '—')}
                                <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                                {infoRow('Target Start', fmtDate(wo.target_start_date))}
                                {infoRow('Target End', fmtDate(wo.target_end_date))}
                                {infoRow('Actual Start', fmtDateTime(wo.actual_start_date))}
                                {infoRow('Actual End', fmtDateTime(wo.actual_end_date))}
                                {infoRow('Created', fmtDateTime(wo.created_at))}
                                <div style={{ borderTop: '1px solid #e0ddd8', margin: '3px 0' }} />
                                {infoRow('Logged', `${(wo.qty_completed_total ?? 0).toFixed(2)}${wo.qty != null ? ` / ${wo.qty}` : ''}`)}
                                {(wo.qty_rejected_total ?? 0) > 0 && infoRow('Rejected', (wo.qty_rejected_total ?? 0).toFixed(2))}
                                {infoRow('Runs', `${sum.runs.length} (${sum.completed} completed)`)}
                                {wo.notes && (
                                    <div style={{ marginTop: 4, padding: '2px 5px', background: '#fffbe6', border: '1px solid #e0d080', fontSize: 9, fontStyle: 'italic', color: '#666' }}>
                                        {wo.notes}
                                    </div>
                                )}
                            </div>

                            {/* Runs — set parameters against what came off the machine.
                                Set vs actual width/GSM/shrinkage is the whole point of
                                the panel: it is the only place the two sit side by side. */}
                            <div style={{ padding: '6px 8px', background: '#f5f4ef', overflow: 'hidden' }}>
                                <div style={{ ...colHeaderStyle, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                                    <span>Runs ({sum.runs.length})</span>
                                    {canManage && (
                                        <XPActionButton
                                            tone="success"
                                            icon="bi-plus-lg"
                                            label="Create Run"
                                            title="Cut a setting run on this work order"
                                            onClick={() => handleOpenCreateRun(wo)}
                                        />
                                    )}
                                </div>
                                {runsLoading && !sum.runs.length ? (
                                    <div style={{ color: '#aaa', fontStyle: 'italic', fontSize: 9 }}>Loading...</div>
                                ) : sum.runs.length === 0 ? (
                                    <div style={{ color: '#aaa', fontStyle: 'italic', fontSize: 9 }}>No runs on this work order.</div>
                                ) : (
                                    <div style={{ maxHeight: 240, overflow: 'auto' }}>
                                        <table style={{ ...lvSubTable(), border: 'none', minWidth: 940 }}>
                                            <thead>
                                                <tr>
                                                    <th style={{ ...subTh, width: 34 }}>Run</th>
                                                    <th style={{ ...subTh, width: 92 }}>Machine</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 62 }}>Substrate</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 52 }}>Temp</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 56 }}>Speed</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 62 }} title="Width the machine was set to">Set W</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 56 }}>Overfeed</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 62 }} title="Width measured off the machine">Act. W</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 56 }}>Act. GSM</th>
                                                    <th style={{ ...subTh, textAlign: 'right', width: 62 }}>Shrink %</th>
                                                    <th style={{ ...subTh, width: 78 }}>Status</th>
                                                    <th style={{ ...subTh, width: 110 }}>Output Lot</th>
                                                    <th style={{ ...subTh, width: 96 }}>Started</th>
                                                    <th style={{ ...subTh, width: 96 }}>Completed</th>
                                                    <th style={{ ...subTh, width: 30 }} />
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {sum.runs.map((run: any, ri: number) => (
                                                    <tr key={run.id} style={lvSubRow(ri)}>
                                                        <td style={{ ...subTd, fontWeight: 'bold' }}>#{run.run_number}</td>
                                                        <td style={{ ...subTd, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={run.machine_name || undefined}>
                                                            {run.machine_name || <Dash />}
                                                        </td>
                                                        <td style={{ ...subTd, textAlign: 'right' }}>{fmtNum(run.substrate_qty)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right' }}>{fmtNum(run.temperature_c, 1)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right' }}>{fmtNum(run.speed_mpm, 1)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right', color: '#666' }}>{fmtNum(run.width_cm, 1)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right', color: '#666' }}>{fmtNum(run.overfeed_pct, 2)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtNum(run.actual_width_cm, 1)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtNum(run.actual_gsm, 2)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtNum(run.actual_shrinkage_pct, 2)}</td>
                                                        <td style={subTd}><StatusChip status={run.status || 'PENDING'} tint /></td>
                                                        <td style={{ ...subTd, fontFamily: CODE_FONT, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={run.output_batch_number || undefined}>
                                                            {run.output_batch_number || <Dash />}
                                                        </td>
                                                        <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.started_at)}</td>
                                                        <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.completed_at)}</td>
                                                        <td style={{ ...subTd, textAlign: 'right' }}>
                                                            {canStart && (!run.status || run.status === 'PENDING') && (
                                                                <XPActionButton tone="primary" icon="bi-play-fill"
                                                                    title="Start this setting run"
                                                                    onClick={() => handleStartRun(run)}
                                                                />
                                                            )}
                                                            {canComplete && run.status === 'IN_PROGRESS' && (
                                                                <XPActionButton tone="success" icon="bi-check-lg"
                                                                    title="Complete this run and record the output lot"
                                                                    onClick={() => { setShowCompleteModal(run); setCompleteForm(EMPTY_COMPLETE); setErrorMsg(null); }}
                                                                />
                                                            )}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        </div>
                    </ExpandedRowPanel>
                </td>
            </tr>
        );
    };

    // ── Render ────────────────────────────────────────────────────────────────
    return (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, fontFamily: xpFont}}>
            {/* Filter bar */}
            <div style={filterBarStyle}>
                <label style={{ fontSize: 10, color: '#000', whiteSpace: 'nowrap' }}>Filter:</label>
                <SearchField value={searchInput} onChange={setSearch} placeholder="Search WO / MO..." width={160} />
                <select value={filterStatus} onChange={e => setFilterStatus(e.target.value)}
                    style={{ ...formInput, width: 110 }}>
                    <option value="">All Statuses</option>
                    {STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                </select>
                <select value={filterWC} onChange={e => setFilterWC(e.target.value)}
                    style={{ ...formInput, width: 150 }}>
                    <option value="">All Machines</option>
                    {setMachines.map((wc: any) => <option key={wc.id} value={wc.id}>{wc.name}</option>)}
                </select>
                {(filterStatus || filterWC || searchInput) && (
                    <button onClick={() => { setFilterStatus(''); setFilterWC(''); setSearch(''); }}
                        style={{ ...formInput, width: 'auto', cursor: 'pointer', height: 20 }}>
                        Clear
                    </button>
                )}
                <ToolbarCount right>
                    {loading ? 'Loading...' : `${woTotal} setting work order${woTotal === 1 ? '' : 's'}`}
                </ToolbarCount>
                <ColumnsButton table="setting-orders" />
            </div>

            {/* Table */}
            <div className="table-responsive" style={{ flex: 1, overflow: 'auto', minHeight: 0, background: '#fff' }}>
                <ResizableTable data-cols="setting-orders" defaults={ST_COL_W}
                    style={{ width: '100%', minWidth: 1556, borderCollapse: 'collapse', tableLayout: 'fixed', fontSize: 11, fontFamily: xpFont, background: '#fff'}}
                >
                    <thead>
                        <tr>
                            <th style={{ ...thStyle, width: 22, padding: '3px 4px' }} />
                            <th style={{ ...thStyle, width: 26, padding: '3px 4px' }} />
                            {([
                                ['WO', 'code'], ['MO', 'mo'], ['Product', 'product'], ['Variant', ''],
                                ['Machine', 'wc'], ['Setting', ''], ['Width set / act', ''],
                                ['Target / Done', 'done'], ['Runs', ''], ['Output Lot', 'lot'],
                                ['Status', 'status'], ['', ''],
                            ] as [string, string][]).map(([h, key], i) => (
                                <SortableTh key={`${h}-${i}`}
                                    sort={sort} colKey={key || null} onSort={toggleSort}
                                    style={{ ...thStyle, textAlign: h === '' ? 'right' : 'left' }}>
                                    {h}
                                </SortableTh>
                            ))}
                        </tr>
                    </thead>
                    <tbody ref={listBodyRef}>
                        {workOrders.length === 0 && (loading ? (
                            <TableSkeleton rows={SKEL_PAGE_ROWS} cols={skel.cols ?? COLS} tdStyle={tdBase} rowHeight={skel.rowHeight} fillHeight={skel.fillHeight} />
                        ) : (
                            <tr>
                                <td colSpan={COLS} style={{ padding: 0 }}>
                                    <XPEmptyState message="No setting work orders found." icon="bi-thermometer-half" />
                                </td>
                            </tr>
                        ))}
                        {sortedWOs.map((wo: any, idx: number) => {
                            const id = String(wo.id);
                            const isExpanded = expandedId === id;
                            const sum = summarize(runsByWo[id] || []);
                            const cur = sum.current;
                            const toggleRow = () => setExpandedId(prev => prev === id ? null : id);
                            // The first row of a shade-on-a-machine carries the group
                            // header: the server orders by exactly this pair, so equal
                            // keys are adjacent and comparing with the row above is enough.
                            const gKey = groupKeyOf(wo);
                            const isGroupHead = grouped && (idx === 0 || groupKeyOf(sortedWOs[idx - 1]) !== gKey);
                            const rowsInGroup = isGroupHead ? groupRows(gKey) : [];
                            const pickedInGroup = rowsInGroup.filter((w: any) => selected.has(String(w.id)));
                            // The group IS the setup, so ticking nothing means "all of it".
                            // Ticking is for leaving an order OUT.
                            const setupWos = pickedInGroup.length ? pickedInGroup : rowsInGroup;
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
                                            <td colSpan={COLS - 1} style={{ ...tdBase, padding: '2px 6px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                    <VariantChips
                                                        colorVariant={wo.color_label}
                                                        colorCode={wo.color_code}
                                                        colorName={wo.color_name}
                                                        colorHex={wo.color_hex}
                                                        labdipCode={wo.labdip_variant_code}
                                                    />
                                                    <span style={{ fontWeight: 'bold', color: '#333' }}>
                                                        {wo.work_center_name || 'No machine'}
                                                    </span>
                                                    <span style={{ color: '#666' }}>
                                                        {rowsInGroup.length} order{rowsInGroup.length === 1 ? '' : 's'} on this page
                                                    </span>
                                                    <span style={{ marginLeft: 'auto' }} />
                                                    {canManage && (
                                                        <XPActionButton
                                                            tone="primary"
                                                            icon="bi-thermometer-half"
                                                            label={`Set Up Machine (${setupWos.length})`}
                                                            title={pickedInGroup.length
                                                                ? 'One machine, one setup — every ticked order takes these settings'
                                                                : 'One machine, one setup — every order in this group takes these settings. Tick rows to leave some out.'}
                                                            onClick={() => {
                                                                // A group of one shares nothing: hand it to the
                                                                // single-run panel, which is the same form.
                                                                if (setupWos.length < 2) {
                                                                    handleOpenCreateRun(setupWos[0]);
                                                                    return;
                                                                }
                                                                handleOpenBulk(setupWos);
                                                            }}
                                                        />
                                                    )}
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
                                        <ExpanderCell expanded={isExpanded} onToggle={toggleRow} tdStyle={tdBase} tdClassName={''} label="setting order detail" />
                                        <td style={{ ...tdBase, padding: '2px 4px', textAlign: 'center' }} onClick={e => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${wo.code || wo.name} for a shared setup`}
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
                                            ) : <span style={{ color: '#bbb' }}>—</span>}
                                        </td>
                                        <td style={{ ...tdBase, fontSize: 10, color: '#444', overflow: 'hidden' }} title={wo.item_name || ''}>
                                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}>{wo.item_name || '—'}</span>
                                        </td>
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
                                        {/* The work center the WO was dispatched to. The run's own
                                            free-text `machine_name` is a per-run note and lives in the
                                            expanded panel — the two are not the same field. */}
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
                                            })() : <span style={{ color: '#bbb' }}>—</span>}
                                        </td>
                                        {/* Heat and speed off the current run — the two numbers that say
                                            what the machine is actually doing to the cloth. */}
                                        <td style={{ ...tdBase, fontSize: 10, whiteSpace: 'nowrap' }}>
                                            {cur && (cur.temperature_c != null || cur.speed_mpm != null) ? (
                                                <span title="Set temperature and speed of the current run">
                                                    {cur.temperature_c != null ? `${fmtNum(cur.temperature_c, 0)}°C` : '—'}
                                                    <span style={{ color: '#aaa' }}> · </span>
                                                    {cur.speed_mpm != null ? `${fmtNum(cur.speed_mpm, 1)} m/min` : '—'}
                                                </span>
                                            ) : <span style={{ color: '#bbb' }}>—</span>}
                                        </td>
                                        {/* Set width against measured width — the variance the setting
                                            step exists to control. */}
                                        <td style={{ ...tdBase, fontSize: 10, whiteSpace: 'nowrap' }}>
                                            {cur && (cur.width_cm != null || cur.actual_width_cm != null) ? (
                                                <span title="Width the machine was set to, then the width measured off it">
                                                    <span style={{ color: '#666' }}>{fmtNum(cur.width_cm, 1)}</span>
                                                    <span style={{ color: '#aaa' }}> → </span>
                                                    <strong>{fmtNum(cur.actual_width_cm, 1)}</strong>
                                                </span>
                                            ) : <span style={{ color: '#bbb' }}>—</span>}
                                        </td>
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
                                            })() : <span style={{ color: '#bbb' }}>—</span>}
                                        </td>
                                        <td style={{ ...tdBase, fontSize: 10, textAlign: 'center', whiteSpace: 'nowrap' }}>
                                            {sum.runs.length === 0
                                                ? <span style={{ color: '#bbb' }}>—</span>
                                                : (
                                                    <span
                                                        title={`${sum.runs.length} run${sum.runs.length === 1 ? '' : 's'}, ${sum.completed} completed`}
                                                        style={{ fontFamily: CODE_FONT, fontSize: 10, color: sum.open ? '#0058e6' : '#555' }}
                                                    >
                                                        {sum.completed}/{sum.runs.length}
                                                    </span>
                                                )}
                                        </td>
                                        <td style={{ ...tdBase, fontSize: 10, overflow: 'hidden' }} title={sum.outputLot || undefined}>
                                            {sum.outputLot
                                                ? <CodeChip code={sum.outputLot} tier={2} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} />
                                                : <span style={{ color: '#bbb' }}>—</span>}
                                        </td>
                                        <td style={tdBase}>
                                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 5 }}>
                                                <StatusChip status={wo.status || 'PENDING'} />
                                                <StagingIcon status={wo.staging_status} />
                                            </div>
                                        </td>
                                        <td style={{ ...tdBase, textAlign: 'right', whiteSpace: 'nowrap' }} onClick={e => e.stopPropagation()}>
                                            {/* Acts on the WO's open run; every run is reachable in the
                                                expanded panel. Nothing shows when there is no run yet —
                                                cutting one is a deliberate act, from the panel. */}
                                            {canStart && sum.open && (!sum.open.status || sum.open.status === 'PENDING') && (
                                                <XPActionButton tone="primary" icon="bi-play-fill"
                                                    title={`Start run #${sum.open.run_number}`}
                                                    onClick={() => handleStartRun(sum.open)}
                                                />
                                            )}
                                            {canComplete && sum.open?.status === 'IN_PROGRESS' && (
                                                <XPActionButton tone="success" icon="bi-check-lg"
                                                    title={`Complete run #${sum.open.run_number} and record the output lot`}
                                                    onClick={() => { setShowCompleteModal(sum.open); setCompleteForm(EMPTY_COMPLETE); setErrorMsg(null); }}
                                                />
                                            )}
                                        </td>
                                    </tr>
                                    {isExpanded && renderDetailPanel(wo, sum)}
                                </React.Fragment>
                            );
                        })}
                    </tbody>
                </ResizableTable>
            </div>

            <Pager page={page} total={woTotal} pageSize={SO_WO_PAGE_SIZE} onPageChange={setPage} hideWhenEmpty />

            {/* Create Run — modal rather than an inline strip: the list is one
                full-width table now, and a form wedged above it pushed every row
                off screen. */}
            {createWo && (
                <ModalWrapper
                    isOpen={!!createWo}
                    onClose={() => { setCreateWo(null); setBulkWos(null); setCreateForm(EMPTY_CREATE); setErrorMsg(null); }}
                    title={bulkWos
                        ? `Set Up Machine — ${bulkWos.length} work orders on ${createWo.work_center_name || 'one machine'}`
                        : `New Setting Run — ${createWo.code || createWo.name}`}
                    size="lg"
                    modeless
                    footer={<>
                        <button
                            className={XP_BTN}
                            onClick={handleCreateRun}
                            disabled={saving}
                            style={{ ...xpBtn(), padding: '3px 16px' }}
                        >
                            {saving ? 'Saving...' : bulkWos ? `Set Up ${bulkWos.length} Runs` : 'Create Run'}
                        </button>
                        <button
                            className={XP_BTN}
                            onClick={() => { setCreateWo(null); setBulkWos(null); setCreateForm(EMPTY_CREATE); setErrorMsg(null); }}
                            disabled={saving}
                            style={{ ...xpBtn(), padding: '3px 16px' }}
                        >
                            Cancel
                        </button>
                    </>}
                >
                    <div>
                        {errorMsg && (
                            <div style={{ background: '#fff3cd', border: '1px solid #ffc107', padding: '3px 8px', fontSize: 11, color: '#664d03', marginBottom: 6 }}>
                                {errorMsg}
                            </div>
                        )}
                        {/* Named rather than counted: a planner about to commit one
                            setup to four orders should see which four. */}
                        {bulkWos && (
                            <div style={{ border: '1px solid #aca899', background: '#f5f4ee', padding: '4px 6px', marginBottom: 6, fontSize: 10 }}>
                                <div style={{ fontWeight: 'bold', color: '#444', marginBottom: 2 }}>
                                    In this setup — {bulkWos.length} orders
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                    {bulkWos.map(w => (
                                        <CodeChip key={String(w.id)} code={`${w.code || w.name}`} tone="accent" />
                                    ))}
                                </div>
                                <div style={{ color: '#888', marginTop: 2 }}>
                                    Each run keeps its own load and output lot — only the machine
                                    settings below are shared.
                                </div>
                            </div>
                        )}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0 12px' }}>
                            <div>
                                {/* Both are per-ORDER, so a shared setup has no single
                                    answer for either. */}
                                {!bulkWos && fieldRow('Input Lot', 'input_batch_id_text')}
                                {!bulkWos && fieldRow('Substrate Qty', 'substrate_qty', 'number', createWo.qty != null ? `WO qty ${createWo.qty}` : undefined)}
                                {fieldRow('Machine Name', 'machine_name', 'text', createWo.work_center_name || undefined)}
                            </div>
                            <div>
                                {fieldRow('Temperature (C)', 'temperature_c', 'number')}
                                {fieldRow('Speed (m/min)', 'speed_mpm', 'number')}
                                {fieldRow('Width (cm)', 'width_cm', 'number')}
                            </div>
                            <div>
                                {fieldRow('Overfeed (%)', 'overfeed_pct', 'number')}
                                {fieldRow('Operator Name', 'operator_name')}
                                <div style={{ marginBottom: 6 }}>
                                    <label style={labelStyle}>Notes</label>
                                    <textarea
                                        style={{ ...xpInput(), height: 38, width: '100%', resize: 'vertical', padding: '2px 4px'}}
                                        value={createForm.notes}
                                        onChange={e => setCreateForm(f => ({ ...f, notes: e.target.value }))}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                </ModalWrapper>
            )}

            {/* Complete Modal — the output lot and what was measured off the machine. */}
            {showCompleteModal && (
                <ModalWrapper
                    isOpen={!!showCompleteModal}
                    onClose={() => { setShowCompleteModal(null); setErrorMsg(null); }}
                    title={`Complete Setting Run #${showCompleteModal.run_number ?? showCompleteModal.id}`}
                    size="sm"
                    modeless
                    footer={
                        <>
                            <button
                                className={XP_BTN}
                                onClick={handleCompleteRun}
                                disabled={completing || !completeForm.output_batch_number.trim()}
                                style={{
                                    ...xpBtn(),
                                    background: !completeForm.output_batch_number.trim()
                                        ? '#d4d0c8'
                                        : 'linear-gradient(to bottom, #b0e8b0, #70c870)',
                                    borderColor: '#0a3e0a #1a5e1a #1a5e1a #0a3e0a',
                                    color: !completeForm.output_batch_number.trim() ? '#888' : '#004000',
                                    opacity: completing ? 0.7 : 1,
                                }}
                            >
                                {completing ? 'Completing...' : 'Complete Run'}
                            </button>
                            <button className={XP_BTN} onClick={() => { setShowCompleteModal(null); setErrorMsg(null); }} style={xpBtn()}>
                                Cancel
                            </button>
                        </>
                    }
                >
                    {errorMsg && (
                        <div style={{ background: '#fff3cd', border: '1px solid #ffc107', padding: '3px 8px', fontSize: 11, color: '#664d03', marginBottom: 6 }}>
                            {errorMsg}
                        </div>
                    )}
                    {/* Output lot number — required */}
                    <div style={{ marginBottom: 8 }}>
                        <label style={labelStyle}>
                            Output Lot Number <span style={{ color: '#c00'}}>*</span>
                        </label>
                        <input
                            type="text"
                            autoFocus
                            style={{ ...xpInput(), width: '100%' }}
                            value={completeForm.output_batch_number}
                            onChange={e => setCompleteForm(f => ({ ...f, output_batch_number: e.target.value }))}
                        />
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0 8px' }}>
                        <div>
                            <label style={labelStyle}>Actual Width (cm)</label>
                            <input
                                type="number"
                                style={{ ...xpInput(), width: '100%' }}
                                value={completeForm.actual_width_cm}
                                onChange={e => setCompleteForm(f => ({ ...f, actual_width_cm: e.target.value }))}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Actual GSM</label>
                            <input
                                type="number"
                                style={{ ...xpInput(), width: '100%' }}
                                value={completeForm.actual_gsm}
                                onChange={e => setCompleteForm(f => ({ ...f, actual_gsm: e.target.value }))}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Actual Shrinkage (%)</label>
                            <input
                                type="number"
                                style={{ ...xpInput(), width: '100%' }}
                                value={completeForm.actual_shrinkage_pct}
                                onChange={e => setCompleteForm(f => ({ ...f, actual_shrinkage_pct: e.target.value }))}
                            />
                        </div>
                    </div>
                </ModalWrapper>
            )}
        </div>
    );
}
