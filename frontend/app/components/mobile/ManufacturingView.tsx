'use client';

import { Fragment, useState, useMemo, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '../shared/Toast';
import { STATUS_COLORS, StatusChip, CodeChip, statusColor, familyColor } from '../shared/xpTheme';
import { SearchField } from '../shared/shellTheme';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import { MobileList, MobileRow, MobileCaption } from '@bryanadamg/terras-ui/components/MobileList';
import { Button } from '@bryanadamg/terras-ui/components/Button';
import { EmptyState } from '@bryanadamg/terras-ui/components/EmptyState';
import { MobileListSkeleton, SkeletonValue } from '@bryanadamg/terras-ui/components/Skeleton';
import { FilterChipBar } from '@bryanadamg/terras-ui/components/FilterChipBar';
import { Callout } from '@bryanadamg/terras-ui/components/MasterDetail';
import { StatTile, StatGrid } from '@bryanadamg/terras-ui/components/StatTile';
import { Input, Select } from '@bryanadamg/terras-ui/components/Field';
import { API_BASE } from '../shared/apiBase';
import { useData } from '../../context/DataContext';
import { useDebouncedCommit } from '../../context/usePaginatedList';
import { useTimezone } from '../../context/TimezoneContext';
import { errorDetail } from '../shared/apiError';

const STATUS_TABS = ['ALL', 'PENDING', 'IN_PROGRESS'] as const;
type StatusFilter = typeof STATUS_TABS[number];

interface MobileManufacturingViewProps {
    manufacturingOrders: any[];
    /** `?mo=` deep link (a scanned SPK QR), seeded into the box like the desktop tab. */
    initialSearch?: string;
    items: any[];
    workCenters: any[];
    boms: any[];
    authFetch: (url: string, options?: any) => Promise<Response>;
    onRefresh: () => void;
}

export default function MobileManufacturingView({
    manufacturingOrders, initialSearch, items, workCenters, boms, authFetch, onRefresh,
}: MobileManufacturingViewProps) {
    const router = useRouter();
    const { showToast } = useToast();

    const [filter, setFilter]           = useState<StatusFilter>('ALL');
    // The box searches the server like the desktop tab does (child MO / WO card /
    // lot / SO codes resolve to their root), not just the loaded page in memory.
    const { pagination, loading: dataLoading } = useData();
    const loading = dataLoading.manufacturingOrders;
    const [search, setSearch]           = useState(pagination.moSearch || '');
    useDebouncedCommit(search, pagination.moSearch, pagination.setMoSearch);
    // A deep link lands after mount; it then commits through the same debounce.
    useEffect(() => { if (initialSearch) setSearch(initialSearch); }, [initialSearch]);
    const { timezone } = useTimezone();
    const dayKey = (v: any) => new Date(v).toLocaleDateString('en-CA', { timeZone: timezone });
    const [expandedId, setExpandedId]   = useState<string | null>(null);
    const [addRunMOId, setAddRunMOId]   = useState<string | null>(null);
    const [runWcId, setRunWcId]         = useState('');
    const [runQty, setRunQty]           = useState('');
    const [submitting, setSubmitting]   = useState(false);
    const [updatingRunId, setUpdatingRunId] = useState<string | null>(null);

    const today = new Date();

    const filtered = useMemo(() => {
        return (manufacturingOrders || [])
            .filter((mo: any) => {
                if (filter !== 'ALL' && mo.status !== filter) return false;
                return true;
            })
            .map((mo: any) => ({
                ...mo,
                // Still open and past its target end day — closed orders never go red.
                isOverdue: !!mo.target_end_date && ['PENDING', 'IN_PROGRESS'].includes(mo.status)
                    && dayKey(mo.target_end_date) < dayKey(today),
            }))
            .sort((a: any, b: any) => {
                if (a.isOverdue && !b.isOverdue) return -1;
                if (!a.isOverdue && b.isOverdue) return 1;
                const order = ['IN_PROGRESS', 'PENDING', 'DELIVERED', 'COMPLETED', 'CANCELLED'];
                return order.indexOf(a.status) - order.indexOf(b.status);
            });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [manufacturingOrders, filter, timezone]);

    const counts: Record<StatusFilter, number> = useMemo(() => ({
        ALL:         (manufacturingOrders || []).length,
        PENDING:     (manufacturingOrders || []).filter((mo: any) => mo.status === 'PENDING').length,
        IN_PROGRESS: (manufacturingOrders || []).filter((mo: any) => mo.status === 'IN_PROGRESS').length,
    }), [manufacturingOrders]);

    const tabLabel: Record<StatusFilter, string> = {
        ALL: 'All', PENDING: 'Pending', IN_PROGRESS: 'In Progress',
    };

    const getRuns = (mo: any) => (mo.work_orders || []).filter((wo: any) => wo.qty != null);
    const getRunQtySum = (mo: any) => getRuns(mo).reduce((s: number, wo: any) => s + parseFloat(wo.qty || 0), 0);
    // Output-side ceiling. Reads the MO's own overdelivery snapshot — NOT
    // bom.tolerance_percentage, which is the input-side material wastage allowance.
    const getToleranceMax = (mo: any) => {
        if (mo.allow_unlimited_overdelivery) return Infinity;
        const tol = mo.overdelivery_tolerance_pct ?? 10;
        return mo.qty * (1 + tol / 100);
    };
    const getRemaining = (mo: any) => Math.max(0, mo.qty - getRunQtySum(mo));

    const handleToggleExpand = (id: string) => {
        setExpandedId(prev => prev === id ? null : id);
        setAddRunMOId(null);
        setRunWcId('');
        setRunQty('');
    };

    const handleOpenAddRun = (mo: any) => {
        setAddRunMOId(mo.id);
        setRunQty(getRemaining(mo).toFixed(2));
        setRunWcId('');
    };

    const handleAddRun = async (mo: any) => {
        const qty = parseFloat(runQty);
        if (!qty || qty <= 0) return;
        setSubmitting(true);
        try {
            const runs = getRuns(mo);
            const res = await authFetch(`${API_BASE}/work-orders`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    manufacturing_order_id: mo.id,
                    name: `Run ${runs.length + 1}`,
                    sequence: runs.length + 1,
                    work_center_id: runWcId || null,
                    qty,
                }),
            });
            if (!res.ok) {
                try {
                    const err = await res.json();
                    showToast(err.detail || 'Failed to create work order', 'danger');
                } catch {
                    showToast('Failed to create work order', 'danger');
                }
            } else {
                onRefresh();
                setAddRunMOId(null);
                setRunWcId('');
                setRunQty('');
            }
        } finally {
            setSubmitting(false);
        }
    };

    const handleRunStatus = async (runId: string, status: string) => {
        setUpdatingRunId(runId);
        try {
            const res = await authFetch(`${API_BASE}/work-orders/${runId}/status?status=${status}`, { method: 'PUT' });
            if (res.ok) onRefresh();
            else showToast(await errorDetail(res, 'Could not change the work order status'), 'danger');
        } finally {
            setUpdatingRunId(null);
        }
    };

    return (
        <div style={{ padding: '0 12px 12px' }}>
            <MobileCaption
                style={{ marginTop: 4 }}
                right={
                    <Button size="sm" icon={<i className="bi bi-qr-code-scan" aria-hidden="true" />} onClick={() => router.push('/scanner')}>
                        Scan MO
                    </Button>
                }
            >
                <i className="bi bi-gear-fill" aria-hidden="true" style={{ marginRight: 5 }} />Manufacturing Orders
            </MobileCaption>
            {/* Toolbar: the same search field and segmented status filter the
                desktop list views use, one size up for a finger (.terras-touch). */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <SearchField value={search} onChange={setSearch} placeholder="Search MO code or item..." style={{ width: '100%' }} />
                </div>
                <ToolbarCount>{loading ? <SkeletonValue width={48} /> : `${filtered.length} MOs`}</ToolbarCount>
            </div>
            <div style={{ marginBottom: 10 }}>
                <FilterChipBar
                    options={STATUS_TABS.map(tab => ({ value: tab, label: tabLabel[tab], count: loading ? undefined : counts[tab] }))}
                    value={filter}
                    onChange={v => setFilter(v as StatusFilter)}
                    style={{ width: '100%' }}
                />
            </div>

            {/* MO List */}
            {loading ? (
                <MobileListSkeleton />
            ) : filtered.length === 0 ? (
                <EmptyState message="No manufacturing orders found" />
            ) : (
                <MobileList>
                    {filtered.map((mo: any) => {
                        const isExpanded = expandedId === mo.id;
                        const runs = getRuns(mo);
                        const runQtySum = getRunQtySum(mo);
                        const remaining = Math.max(0, mo.qty - runQtySum);
                        const maxQty = getToleranceMax(mo);
                        const isAddingRun = addRunMOId === mo.id;
                        const newRunQtyNum = parseFloat(runQty) || 0;
                        const wouldExceed = isAddingRun && (runQtySum + newRunQtyNum) > maxQty;

                        return (
                            <Fragment key={mo.id}>
                                {/* MO row */}
                                <MobileRow
                                    chevron={false}
                                    style={{ borderLeft: `4px solid ${mo.isOverdue ? familyColor('red') : statusColor(mo.status)}` }}
                                    onClick={() => handleToggleExpand(mo.id)}
                                    title={<CodeChip code={mo.code} tone="accent" style={{ fontSize: 15 }} />}
                                    meta={
                                        <>
                                            <span style={{ display: 'block', color: 'var(--terras-mobile-text, #0f1c3f)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{mo.item_name || '—'}</span>
                                            <span style={{ display: 'block', whiteSpace: 'normal', marginTop: 1 }}>
                                                Qty: {parseFloat(mo.qty)}
                                                {runs.length > 0 && (
                                                    <span style={{ marginLeft: 8, color: '#1a4a8a' }}>
                                                        {runs.length} run{runs.length !== 1 ? 's' : ''} — {runQtySum.toFixed(2)} assigned
                                                    </span>
                                                )}
                                                {mo.target_end_date && (
                                                    <span style={{ marginLeft: 8, color: mo.isOverdue ? '#cc0000' : undefined }}>
                                                        {mo.isOverdue && <i className="bi bi-exclamation-triangle-fill" style={{ marginRight: 3 }} />}
                                                        Due: {mo.target_end_date.slice(0, 10)}
                                                    </span>
                                                )}
                                            </span>
                                        </>
                                    }
                                    trail={
                                        <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                                            <StatusChip status={mo.status} />
                                            <span style={{ fontSize: 11, color: 'var(--terras-mobile-text-3, #6b7486)' }}>
                                                {isExpanded ? 'collapse' : 'tap to expand'}
                                            </span>
                                        </span>
                                    }
                                />

                                {/* Expanded runs panel */}
                                {isExpanded && (
                                    <div style={{ borderTop: '1px solid var(--terras-mobile-row-rule, #eef1f6)', borderBottom: '1px solid var(--terras-mobile-row-rule, #eef1f6)', background: 'var(--terras-mobile-ground, #f2f5fb)', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 }}>

                                        {/* Runs list */}
                                        {runs.length === 0 ? (
                                            <div style={{ fontSize: 12, color: 'var(--terras-mobile-text-3, #6b7486)', textAlign: 'center', padding: '8px 0' }}>
                                                No runs assigned. Add a run below.
                                            </div>
                                        ) : (
                                            <div>
                                                <MobileCaption style={{ margin: '0 2px 6px' }}>Runs ({runs.length})</MobileCaption>
                                                <MobileList>
                                                    {runs.map((run: any) => (
                                                        <MobileRow
                                                            key={run.id}
                                                            style={{ borderLeft: `3px solid ${STATUS_COLORS[run.status] || STATUS_COLORS.PENDING}` }}
                                                            title={
                                                                <>
                                                                    {run.name}
                                                                    {run.work_center_name && (
                                                                        <span style={{ fontWeight: 'normal', color: 'var(--terras-mobile-text-2, #4b5568)', marginLeft: 5 }}>@ {run.work_center_name}</span>
                                                                    )}
                                                                </>
                                                            }
                                                            meta={<>Qty: {parseFloat(run.qty)}</>}
                                                            trail={
                                                                <span style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                                                                    <StatusChip status={run.status} />
                                                                    <span style={{ display: 'flex', gap: 4 }}>
                                                                        {run.status === 'PENDING' && (
                                                                            <Button
                                                                                size="sm"
                                                                                tone="primary"
                                                                                disabled={updatingRunId === run.id}
                                                                                onClick={e => { e.stopPropagation(); handleRunStatus(run.id, 'IN_PROGRESS'); }}
                                                                            >
                                                                                Start
                                                                            </Button>
                                                                        )}
                                                                        {run.status === 'IN_PROGRESS' && (
                                                                            <Button
                                                                                size="sm"
                                                                                tone="success"
                                                                                disabled={updatingRunId === run.id}
                                                                                onClick={e => { e.stopPropagation(); handleRunStatus(run.id, 'COMPLETED'); }}
                                                                            >
                                                                                Done
                                                                            </Button>
                                                                        )}
                                                                    </span>
                                                                </span>
                                                            }
                                                        />
                                                    ))}
                                                </MobileList>
                                            </div>
                                        )}

                                        {/* Qty summary */}
                                        <StatGrid>
                                            <StatTile value={parseFloat(mo.qty)} label="Target" />
                                            <StatTile value={runQtySum.toFixed(2)} label="Assigned" />
                                            <StatTile value={remaining.toFixed(2)} label="Remaining" />
                                        </StatGrid>

                                        {/* Add Run */}
                                        {!isAddingRun ? (
                                            <Button
                                                size="touch"
                                                icon={<i className="bi bi-plus-lg" aria-hidden="true" />}
                                                onClick={e => { e.stopPropagation(); handleOpenAddRun(mo); }}
                                                style={{ width: '100%' }}
                                            >
                                                Add Run
                                            </Button>
                                        ) : (
                                            <MobileList style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 6 }}>
                                                <div style={{ fontSize: 11, fontWeight: 'bold', color: 'var(--terras-mobile-text-2, #4b5568)', textTransform: 'uppercase' }}>New Run</div>
                                                <div style={{ display: 'flex', gap: 6 }}>
                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                        <div style={{ fontSize: 11, marginBottom: 2 }}>Work Center</div>
                                                        <Select
                                                            value={runWcId}
                                                            onChange={e => setRunWcId(e.target.value)}
                                                            onClick={e => e.stopPropagation()}
                                                            style={{ width: '100%' }}
                                                        >
                                                            <option value="">— any —</option>
                                                            {workCenters.map((wc: any) => (
                                                                <option key={wc.id} value={wc.id}>{wc.name}</option>
                                                            ))}
                                                        </Select>
                                                    </div>
                                                    <div style={{ flex: 1, minWidth: 0 }}>
                                                        <div style={{ fontSize: 11, marginBottom: 2 }}>Qty</div>
                                                        <Input
                                                            type="number"
                                                            value={runQty}
                                                            onChange={e => setRunQty(e.target.value)}
                                                            onClick={e => e.stopPropagation()}
                                                            min="0.0001"
                                                            step="any"
                                                            style={{ width: '100%' }}
                                                        />
                                                    </div>
                                                </div>
                                                {wouldExceed && (
                                                    <Callout tone="amber">
                                                        Exceeds target + tolerance ({maxQty.toFixed(2)}). Override allowed.
                                                    </Callout>
                                                )}
                                                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                                                    <Button
                                                        size="sm"
                                                        onClick={e => { e.stopPropagation(); setAddRunMOId(null); }}
                                                    >
                                                        Cancel
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        tone="primary"
                                                        disabled={submitting || !runQty || parseFloat(runQty) <= 0}
                                                        onClick={e => { e.stopPropagation(); handleAddRun(mo); }}
                                                    >
                                                        {submitting ? 'Saving...' : 'Add Run'}
                                                    </Button>
                                                </div>
                                            </MobileList>
                                        )}
                                    </div>
                                )}
                            </Fragment>
                        );
                    })}
                </MobileList>
            )}
        </div>
    );
}
