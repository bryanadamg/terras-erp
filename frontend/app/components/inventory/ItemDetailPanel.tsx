import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ExpandedRowPanel } from '@bryanadamg/terras-ui/components/Table';
import { useLanguage } from '../../context/LanguageContext';
import { useTimezone } from '../../context/TimezoneContext';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import { usePaginatedFetch } from '../../context/usePaginatedList';
import { API_BASE } from '../shared/apiBase';
import AuditChanges, { hasAuditChanges } from '../shared/AuditChanges';
import { fmtQty } from '../shared/format';
import { lvSubTable, lvSubTh, lvSubTd, lvSubRow, Dash } from '../shared/listViewTheme';
import { LotChips } from '../shared/LotChips';
import Pager from '../shared/Pager';
import { FieldList, TintCard } from '../shared/RequestDetailPanel';
import { Chip, CodeChip, StatusChip, familyTint, xpBtn, xpFont, XP_BTN } from '../shared/xpTheme';

/**
 * An item's expanded row: the settings made on its form, its stock lot by lot, the
 * open orders and recipes it is in, and its change history (folded, it rarely changes).
 * Mounted only while the row is open, so everything here loads on expand.
 */

const STOCK_PAGE = 8;
const STOCK_VIEW = ['stock_on_hand.view', 'lot.view', 'work_order.view', 'booking_stock.view', 'quarantine.view'];

type Kind = 'sales' | 'making' | 'using' | 'purchase';
interface UsageOrder { code: string; party: string | null; qty: number; uom: string; done: number | null; status: string; due: string | null }
interface UsageBOM { code: string; item_name: string; is_default: boolean }
interface Usage {
    orders: { kind: Kind; total: number; orders: UsageOrder[] }[];
    recipes: UsageBOM[] | null; recipes_total: number;
    used_in: UsageBOM[] | null; used_in_total: number;
}

const q = encodeURIComponent;
const ORDER_HREF: Record<Kind, (code: string) => string> = {
    sales: c => `/sales-orders?so=${q(c)}`,
    making: c => `/manufacturing-orders?mo=${q(c)}`,
    using: c => `/manufacturing-orders?mo=${q(c)}`,
    purchase: c => `/purchase-orders?po=${q(c)}`,
};
const bomHref = (code: string) => `/bom?bom=${q(code)}`;

const note: React.CSSProperties = { fontFamily: xpFont, fontSize: 11, color: '#666', padding: '2px 8px 8px' };
const num: React.CSSProperties = { textAlign: 'right', whiteSpace: 'nowrap' };

function useFetched<T>(url: string | null): { data: T | null; failed: boolean } {
    const { authFetch } = useData();
    const [state, setState] = useState<{ data: T | null; failed: boolean }>({ data: null, failed: false });
    useEffect(() => {
        if (!url) return;
        let live = true;
        (async () => {
            try {
                const res = await authFetch(url);
                if (!res.ok) throw new Error();
                const data = await res.json();
                if (live) setState({ data, failed: false });
            } catch {
                if (live) setState({ data: null, failed: true });
            }
        })();
        return () => { live = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [url]);
    return state;
}

function Settings({ item, attributes, uoms, onEdit }: { item: any; attributes: any[]; uoms: any[]; onEdit?: () => void }) {
    const { t } = useLanguage();
    const { locations } = useData();
    const loc = (id?: string | null) => {
        const l = id && (locations || []).find((x: any) => String(x.id) === String(id));
        return l ? l.full_path || l.name : null;
    };
    const factorIds = new Set((item.packaging_factor_ids || []).map(String));
    const packaging = (uoms || []).flatMap((u: any) => u.factors || [])
        .filter((f: any) => factorIds.has(String(f.id)))
        .map((f: any) => `1 ${f.from_uom_name} = ${fmtQty(f.value, 4)} ${item.uom}`);
    const attrIds = new Set((item.attribute_ids || []).map(String));
    const attrNames = (attributes || []).filter((a: any) => attrIds.has(String(a.id))).map((a: any) => a.name);
    const yesNo = (v: any) => (v ? t('yes') : t('no'));

    return (
        <TintCard title={t('item_settings')} bodyStyle={{ padding: '6px 10px 8px' }}
            right={onEdit && <button type="button" className={XP_BTN} style={xpBtn()} onClick={onEdit}><i className="bi bi-pencil-square" style={{ marginRight: 4 }} />{t('edit')}</button>}>
            <FieldList columns={1} labelWidth={125} fields={[
                { label: t('item_lot_tracked'), value: yesNo(item.lot_tracked) },
                { label: t('item_make_to_stock'), value: yesNo(item.is_decoupling_point) },
                { label: t('item_reorder_point'), value: item.min_stock_level != null ? `${fmtQty(item.min_stock_level)} ${item.uom}` : `10 ${item.uom} (${t('item_not_set')})` },
                { label: t('item_default_source'), value: loc(item.default_source_location_id) },
                { label: t('item_default_putaway'), value: loc(item.default_putaway_location_id) },
                { label: t('item_default_reject'), value: loc(item.default_reject_location_id) },
                { label: t('item_packaging_units'), value: packaging.join('\n') },
                { label: t('attributes'), value: attrNames.join(', ') },
                ...(item.ends != null ? [{ label: t('ends'), value: String(item.ends) }] : []),
            ]} />
        </TintCard>
    );
}

function Recipes({ usage }: { usage: Usage }) {
    const { t } = useLanguage();
    if (!usage.recipes || !usage.used_in) return null;
    const list = (boms: UsageBOM[], total: number, body: (b: UsageBOM) => React.ReactNode) => boms.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 3, alignItems: 'flex-start' }}>
            {boms.map(b => <span key={b.code}>{body(b)}</span>)}
            {total > boms.length && <span style={{ color: '#666' }}>+{total - boms.length} {t('item_more')}</span>}
        </div>
    );
    return (
        <TintCard title={t('item_recipes')} bodyStyle={{ padding: '6px 10px 8px' }}>
            <FieldList columns={1} labelWidth={125} fields={[
                { label: t('item_made_with'), value: list(usage.recipes, usage.recipes_total, b => (
                    <><Link href={bomHref(b.code)}><CodeChip code={b.code} style={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }} /></Link>{b.is_default && usage.recipes_total > 1 && ` (${t('item_default')})`}</>
                )) || null },
                { label: t('item_used_in'), value: list(usage.used_in, usage.used_in_total, b => (
                    <Link href={bomHref(b.code)} title={b.code}>{b.item_name}</Link>
                )) || null },
            ]} />
        </TintCard>
    );
}

function StockAndLots({ item }: { item: any }) {
    const { t } = useLanguage();
    const { authFetch, locations } = useData();
    const { rows, total, meta, loading, error, page, setPage } = usePaginatedFetch<any>({
        endpoint: `${API_BASE}/stock/balance/paginated`, authFetch, pageSize: STOCK_PAGE,
        params: { item_id: item.id },
    });
    const pathById = useMemo(() => new Map((locations || []).map((l: any) => [String(l.id), l.full_path || l.name])), [locations]);
    const low = rows[0]?.low_stock;
    const totals = (meta.qty_totals || []).map((x: any) => `${fmtQty(x.qty)} ${x.uom}`).join(' · ');

    return (
        <TintCard title={t('item_stock_lots')} right={
            <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                {low && <Chip tone={familyTint('amber')} size="xs" bold icon="bi-exclamation-triangle-fill">{t('low_stock')}</Chip>}
                {totals}
            </span>}>
            {error ? <div style={{ ...note, color: '#8b0000' }}>{t('item_load_failed')}</div>
                : rows.length === 0 ? <div style={note}>{loading ? t('loading') : t('item_no_stock')}</div>
                : (
                    <>
                        <table style={lvSubTable()}>
                            <thead><tr>
                                <th style={lvSubTh()}>{t('lot')}</th>
                                <th style={lvSubTh()}>{t('location')}</th>
                                <th style={{ ...lvSubTh(), ...num }}>{t('qty')}</th>
                            </tr></thead>
                            <tbody>
                                {rows.map((b: any, i: number) => (
                                    <tr key={`${b.location_id}-${b.batch_key}-${i}`} style={lvSubRow(i)}>
                                        <td style={lvSubTd()}>
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                                                {b.batch_key ? <CodeChip code={b.batch_number || b.batch_key} /> : <Dash />}
                                                {b.quality_status !== 'GOOD' && <StatusChip status={b.quality_status} tint />}
                                                <LotChips batch={b} showOrder />
                                            </div>
                                        </td>
                                        <td style={lvSubTd()}>{pathById.get(String(b.location_id)) || b.location_name}</td>
                                        <td style={{ ...lvSubTd(), ...num }}>
                                            {fmtQty(b.qty)} {b.item_uom}
                                            {b.alt_qty != null && <span style={{ color: '#666' }}> · {fmtQty(b.alt_qty)} {b.alt_uom}</span>}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        {total > STOCK_PAGE && <Pager page={page} total={total} pageSize={STOCK_PAGE} onPageChange={setPage} />}
                    </>
                )}
        </TintCard>
    );
}

function OpenOrders({ usage }: { usage: Usage }) {
    const { t } = useLanguage();
    const { formatDate } = useTimezone();
    const groups = usage.orders.filter(g => g.total > 0);
    if (usage.orders.length === 0) return null;   // may view none of the order pages
    return (
        <TintCard title={t('open_orders')}>
            {groups.length === 0 ? <div style={note}>{t('item_no_orders')}</div> : (
                <table style={lvSubTable()}>
                    <thead><tr>
                        <th style={lvSubTh()}>{t('item_order')}</th>
                        <th style={lvSubTh()}>{t('item_order_for')}</th>
                        <th style={{ ...lvSubTh(), ...num }}>{t('qty')}</th>
                        <th style={lvSubTh()}>{t('status')}</th>
                        <th style={lvSubTh()}>{t('due_date')}</th>
                    </tr></thead>
                    <tbody>
                        {groups.map(g => (
                            <React.Fragment key={g.kind}>
                                <tr style={{ background: '#f1eee4' }}>
                                    <td colSpan={5} style={{ ...lvSubTd(), fontWeight: 'bold' }}>
                                        {t(`item_orders_${g.kind}`)} ({g.total})
                                        {g.total > g.orders.length && <span style={{ fontWeight: 'normal', color: '#666' }}> · {t('item_first_due').replace('{n}', String(g.orders.length))}</span>}
                                    </td>
                                </tr>
                                {g.orders.map(o => (
                                    <tr key={o.code}>
                                        <td style={lvSubTd()}><Link href={ORDER_HREF[g.kind](o.code)}><CodeChip code={o.code} /></Link></td>
                                        <td style={lvSubTd()}>{o.party || <Dash />}</td>
                                        <td style={{ ...lvSubTd(), ...num }}>{o.done != null && `${fmtQty(o.done)} / `}{fmtQty(o.qty)} {o.uom}</td>
                                        <td style={lvSubTd()}><StatusChip status={o.status} tint /></td>
                                        <td style={{ ...lvSubTd(), whiteSpace: 'nowrap' }}>{o.due ? formatDate(o.due) : <Dash />}</td>
                                    </tr>
                                ))}
                            </React.Fragment>
                        ))}
                    </tbody>
                </table>
            )}
        </TintCard>
    );
}

function EventLog({ itemId }: { itemId: string }) {
    const { t } = useLanguage();
    const { formatDateTime } = useTimezone();
    const { users, refreshUsers } = useUser();
    const [open, setOpen] = useState(false);
    const [openChanges, setOpenChanges] = useState<string | null>(null);
    const { data, failed } = useFetched<{ items: any[] }>(open ? `${API_BASE}/audit-logs?entity_type=Item&entity_id=${itemId}&limit=50` : null);
    const nameById = useMemo(() => Object.fromEntries((users || []).map((u: any) => [u.id, u.full_name || u.username])), [users]);
    const logs = data?.items || [];
    const toggle = () => {
        // Names for "Performed by": the items page has no other reason to load users.
        if (!open && !users?.length) refreshUsers();
        setOpen(!open);
    };

    return (
        <div>
            <button type="button" className={XP_BTN} style={xpBtn()} onClick={toggle} aria-expanded={open}>
                <i className={`bi bi-chevron-${open ? 'down' : 'right'}`} style={{ marginRight: 4 }} />{t('item_event_log')}
            </button>
            {open && (failed ? <div style={{ ...note, color: '#8b0000', paddingTop: 6 }}>{t('item_load_failed')}</div>
                : !data ? <div style={{ ...note, paddingTop: 6 }}>{t('loading')}</div>
                : logs.length === 0 ? <div style={{ ...note, paddingTop: 6 }}>{t('item_no_events')}</div>
                : (
                    <table style={{ ...lvSubTable(), marginTop: 6 }}>
                        <thead><tr>
                            <th style={{ ...lvSubTh(), width: 150 }}>{t('item_event_time')}</th>
                            <th style={{ ...lvSubTh(), width: 130 }}>{t('item_event_action')}</th>
                            <th style={{ ...lvSubTh(), width: 140 }}>{t('item_event_by')}</th>
                            <th style={lvSubTh()}>{t('item_event_details')}</th>
                        </tr></thead>
                        <tbody>
                            {logs.map((log: any, i: number) => {
                                const hasChanges = hasAuditChanges(log.changes);
                                const shown = openChanges === log.id;
                                return (
                                    <React.Fragment key={log.id}>
                                        <tr style={{ ...lvSubRow(i, { zebra: true }), cursor: hasChanges ? 'pointer' : 'default' }}
                                            onClick={() => hasChanges && setOpenChanges(shown ? null : log.id)}>
                                            <td style={{ ...lvSubTd(), whiteSpace: 'nowrap' }}>{formatDateTime(log.timestamp)}</td>
                                            <td style={lvSubTd()}><StatusChip status={log.action} /></td>
                                            <td style={lvSubTd()} title={log.user_id || undefined}>
                                                {nameById[log.user_id] || (log.user_id ? `User ${String(log.user_id).split('-')[0]}` : 'System')}
                                            </td>
                                            <td style={lvSubTd()}>
                                                {log.details || <Dash />}
                                                {hasChanges && <i className={`bi bi-chevron-${shown ? 'up' : 'down'}`} style={{ marginLeft: 6, fontSize: 9, color: '#0058e6' }} />}
                                            </td>
                                        </tr>
                                        {shown && <tr><td colSpan={4} style={{ padding: '4px 8px 6px' }}><AuditChanges changes={log.changes} /></td></tr>}
                                    </React.Fragment>
                                );
                            })}
                        </tbody>
                    </table>
                ))}
        </div>
    );
}

export default function ItemDetailPanel({ item, attributes, uoms, onEdit }: { item: any; attributes: any[]; uoms: any[]; onEdit?: () => void }) {
    const { t } = useLanguage();
    const { hasAnyPermission } = useUser();
    const { data: usage, failed } = useFetched<Usage>(`${API_BASE}/items/${item.id}/usage`);
    const column: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 };

    return (
        <ExpandedRowPanel style={{ padding: 8, whiteSpace: 'normal' }}>
            <div className="phone-stack" style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 1fr) minmax(0, 2.4fr)', gap: 8, alignItems: 'start', marginBottom: 8 }}>
                <div style={column}>
                    <Settings item={item} attributes={attributes} uoms={uoms} onEdit={onEdit} />
                    {usage && <Recipes usage={usage} />}
                </div>
                <div style={column}>
                    {hasAnyPermission(...STOCK_VIEW) && <StockAndLots item={item} />}
                    {usage ? <OpenOrders usage={usage} />
                        : <div style={failed ? { ...note, color: '#8b0000' } : note}>{failed ? t('item_load_failed') : t('loading')}</div>}
                </div>
            </div>
            <EventLog itemId={String(item.id)} />
        </ExpandedRowPanel>
    );
}
