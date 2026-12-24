'use client';

import { useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useLanguage } from '../../context/LanguageContext';
import { familyColor, familyTint, ProgressBar, StatusChip, type StatusFamily, CodeChip, CODE_FONT, SkeletonValue } from '../shared/xpTheme';
import { MobileCaption, MobileList, MobileRow } from '@bryanadamg/terras-ui/components/MobileList';
import { StatTile, StatGrid } from '@bryanadamg/terras-ui/components/StatTile';
import { Button } from '@bryanadamg/terras-ui/components/Button';
import { EmptyState } from '@bryanadamg/terras-ui/components/EmptyState';
import { ListSkeleton } from '@bryanadamg/terras-ui/components/Skeleton';

// Severity families for the action-item rows — same five as STATUS_FAMILY.
const SEV_FAMILY: Record<'crit' | 'warn' | 'info', StatusFamily> = { crit: 'red', warn: 'amber', info: 'blue' };

const SEV_ICON: Record<'crit' | 'warn' | 'info', string> = { crit: 'bi-x-octagon-fill', warn: 'bi-exclamation-triangle-fill', info: 'bi-info-circle-fill' };

const CARD: React.CSSProperties = {
    background: 'var(--terras-mobile-card-bg, #fff)',
    border: '1px solid var(--terras-mobile-card-border, #d3dae8)',
    borderRadius: 8,
};

/** `pct` undefined = not served to this role, which is not 100%. */
function PctBar({ label, pct, good, pending }: { label: string; pct?: number; good: number; pending: boolean }) {
    const tone: StatusFamily = pct === undefined ? 'gray' : pct > good ? 'green' : 'amber';
    return (
        <div style={{ ...CARD, padding: '8px 10px', flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase', letterSpacing: 0.5, color: 'var(--terras-mobile-text-3, #6b7486)', marginBottom: 3 }}>{label}</div>
            <div style={{ fontFamily: CODE_FONT, fontSize: 20, fontWeight: 'bold', color: familyColor(tone), lineHeight: 1 }}>{pending ? <SkeletonValue width={48} height={15} /> : pct === undefined ? '—' : `${pct.toFixed(0)}%`}</div>
            <div style={{ marginTop: 4 }}>
                <ProgressBar pct={pct ?? 0} tone={tone} height={7} title={label} />
            </div>
        </div>
    );
}

export default function MobileDashboardView({ items, stockBalance, workOrders, kpis, summary, itemIndex, loading }: any) {
    const router = useRouter();
    const { t } = useLanguage();
    const today = new Date();
    const hasSummary = !!summary;

    const resolveName = (id: string) =>
        itemIndex?.[String(id)]?.name || (items || []).find((i: any) => i.id === id)?.name || id;

    const metrics = {
        totalItems: kpis?.total_items,
        lowStock:   kpis?.low_stock,
        activeWO:   kpis?.active_wo,
        pendingWO:  kpis?.pending_wo,
        openOrders: kpis?.open_sos ?? summary?.open_so_count,
    };

    // Undefined until served, and for good where /dashboard/summary omits the block
    // a role has no permission for. Shown as a dash, never as 0 or 100%.
    const prodYield = summary?.production_yield;
    const deliveryReadiness = summary?.delivery_readiness;

    const overdueWOs = (workOrders || []).filter((w: any) =>
        ['IN_PROGRESS', 'PENDING'].includes(w.status) &&
        w.target_end_date && new Date(w.target_end_date) < today
    );

    // namedLowStock + shortSOs come from the server summary (the full stock-balance
    // and all sales-orders are no longer shipped to the dashboard).
    const namedLowStock: any[] = hasSummary
        ? (summary.low_stock_items || []).map((l: any) => ({ id: l.item_id, name: l.item_name, totalStock: l.total_qty, minLevel: l.min_level }))
        : [];
    const shortSOs: any[] = hasSummary ? (summary.short_orders || []) : [];

    const actionItems = useMemo(() => {
        const list: { sev: 'crit' | 'warn' | 'info'; title: string; sub: string }[] = [];
        namedLowStock.forEach((i: any) => { const out = i.totalStock <= 0; list.push({ sev: out ? 'crit' : 'warn', title: `${i.name} — ${out ? 'OUT' : 'LOW'}`, sub: `Stock ${i.totalStock} · reorder at ${i.minLevel}` }); });
        if (metrics.lowStock > namedLowStock.length)
            list.push({ sev: 'crit', title: `${metrics.lowStock - namedLowStock.length} more low-stock items`, sub: 'Check inventory' });
        overdueWOs.slice(0, 3).forEach((w: any) => {
            list.push({ sev: 'warn', title: `${w.code} — Overdue`, sub: `${resolveName(w.item_id)} · due ${w.target_end_date?.slice(0, 10) || '?'}` });
        });
        shortSOs.slice(0, 2).forEach((so: any) => {
            list.push({ sev: 'warn', title: `${so.code} — Material Gap`, sub: `${so.short_lines} of ${so.total_lines} lines unfulfilled` });
        });
        if (metrics.pendingWO > 0)
            list.push({ sev: 'info', title: `${metrics.pendingWO} WO${metrics.pendingWO > 1 ? 's' : ''} ready to release`, sub: 'Review and start production' });
        return list;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [summary, overdueWOs, metrics.lowStock, metrics.pendingWO]);

    const activeWOList = useMemo(() => {
        return (workOrders || [])
            .filter((w: any) => ['IN_PROGRESS', 'PENDING'].includes(w.status))
            .map((w: any) => ({
                ...w,
                isOverdue: w.target_end_date && new Date(w.target_end_date) < today,
                itemName: resolveName(w.item_id),
                progress: parseFloat(w.qty) > 0 ? Math.min(100, (parseFloat(w.qty_completed_total || 0) / parseFloat(w.qty)) * 100) : 0,
            }))
            .sort((a: any, b: any) => {
                if (a.isOverdue && !b.isOverdue) return -1;
                if (!a.isOverdue && b.isOverdue) return 1;
                if (a.status === 'IN_PROGRESS' && b.status !== 'IN_PROGRESS') return -1;
                return 0;
            })
            .slice(0, 10);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [workOrders, items, itemIndex]);

    const kpiCards = [
        { label: t('total_skus'),  value: metrics.totalItems, icon: 'bi-tags-fill',        alert: false },
        { label: t('low_stock'),   value: metrics.lowStock,   icon: 'bi-exclamation-triangle-fill', alert: metrics.lowStock > 0 },
        { label: t('active_wo'),   value: metrics.activeWO,   icon: 'bi-gear-fill',         alert: false },
        { label: t('pending_wo'),  value: metrics.pendingWO,  icon: 'bi-clock-history',     alert: false },
        { label: t('open_orders'), value: metrics.openOrders, icon: 'bi-bag-fill',          alert: false },
        { label: t('samples'),     value: kpis?.active_samples, icon: 'bi-eyedropper',  alert: false },
    ];

    const activeCount = (workOrders || []).filter((w: any) => ['IN_PROGRESS', 'PENDING'].includes(w.status)).length;

    return (
        <div style={{ padding: '0 12px 12px' }}>

            {/* KPI tiles + rate bars */}
            <MobileCaption>{t('system_status') || 'System Status'}</MobileCaption>
            <StatGrid columns={2}>
                {kpiCards.map(k => (
                    <StatTile
                        key={k.label}
                        value={loading.dashboard && k.value === undefined ? <SkeletonValue height={13} /> : k.value ?? '—'}
                        family={k.alert ? 'red' : undefined}
                        label={<><i className={`bi ${k.icon}`} style={{ marginRight: 4 }} aria-hidden="true" />{k.label}</>}
                    />
                ))}
            </StatGrid>
            <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                <PctBar label={t('production_yield')} pct={prodYield} good={90} pending={loading.dashboard && !summary} />
                <PctBar label={t('delivery_readiness')} pct={deliveryReadiness} good={80} pending={loading.dashboard && !summary} />
            </div>

            {/* Needs Attention */}
            {actionItems.length > 0 && (
                <>
                    <MobileCaption right={actionItems.length}>{t('action_items') || 'Needs Attention'}</MobileCaption>
                    <MobileList>
                        {actionItems.slice(0, 5).map((item, i) => {
                            const fam = SEV_FAMILY[item.sev];
                            return (
                                <MobileRow
                                    key={i}
                                    lead={<i className={`bi ${SEV_ICON[item.sev]}`} style={{ fontSize: 18, color: familyColor(fam) }} aria-hidden="true" />}
                                    title={<span style={{ color: familyTint(fam).color }}>{item.title}</span>}
                                    meta={item.sub}
                                    style={{ borderLeft: `4px solid ${familyColor(fam)}` }}
                                />
                            );
                        })}
                    </MobileList>
                </>
            )}

            {/* Active Work Orders */}
            <MobileCaption
                right={
                    <Button size="sm" tone="default" icon={<i className="bi bi-box-arrow-up-right" aria-hidden="true" />} onClick={() => router.push('/work-orders')}>
                        View all
                    </Button>
                }
            >
                {t('work_orders')}
            </MobileCaption>
            {loading.dashboardWorkOrders && activeWOList.length === 0 ? (
                <MobileList><ListSkeleton rows={5} padding="12px" /></MobileList>
            ) : activeWOList.length === 0 ? (
                <MobileList><EmptyState message={t('no_active_production')} /></MobileList>
            ) : (
                <>
                    <MobileList>
                        {activeWOList.map((wo: any) => (
                            <MobileRow
                                key={wo.id}
                                style={{ borderLeft: `4px solid ${familyColor(wo.isOverdue ? 'red' : wo.status === 'IN_PROGRESS' ? 'blue' : 'gray')}` }}
                                title={<CodeChip code={wo.code} tone="accent" style={{ fontSize: 14 }} />}
                                meta={<>
                                    {wo.isOverdue && (
                                        <span style={{ color: '#cc0000', fontWeight: 'bold', marginRight: 6 }}>
                                            <i className="bi bi-exclamation-triangle-fill" style={{ marginRight: 3 }} aria-hidden="true" />Overdue
                                        </span>
                                    )}
                                    {wo.itemName}
                                </>}
                                trail={
                                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
                                        <StatusChip status={wo.isOverdue ? 'OVERDUE' : wo.status} />
                                        <div style={{ width: 96 }}>
                                            <ProgressBar
                                                pct={wo.progress}
                                                tone={wo.isOverdue ? 'red' : wo.progress >= 100 ? 'green' : wo.status === 'IN_PROGRESS' ? 'blue' : 'gray'}
                                                height={8}
                                                label="outside"
                                            />
                                        </div>
                                    </div>
                                }
                            />
                        ))}
                    </MobileList>
                    {activeCount > 10 && (
                        <Button size="touch" tone="primary" block icon={<i className="bi bi-list-ul" aria-hidden="true" />} onClick={() => router.push('/work-orders')} style={{ marginTop: 8 }}>
                            View all {activeCount} work orders
                        </Button>
                    )}
                </>
            )}
        </div>
    );
}
