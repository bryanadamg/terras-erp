'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import { useTimezone } from '../../context/TimezoneContext';
import { useToast } from '../shared/Toast';
import { saveResponse } from '../shared/download';
import { xpFont, TableSkeleton } from '../shared/xpTheme';
import { field as xpInput, bevel as sharedXpBevel, toolbar as sharedXpToolbar } from '@bryanadamg/terras-ui/styles';
import { useSortable, SortableTh } from '@bryanadamg/terras-ui/components/Table';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import { SearchField, pageFillStyle, scrollAreaStyle, RefreshButton } from '../shared/shellTheme';
import { lvThSticky, lvZebra, TableEmpty, ResizableTable } from '../shared/listViewTheme';
import TreeSelect, { buildCategoryTree, expandCategoryFilterValue, buildLocationFilterTree, expandLocationFilterValue } from '../shared/TreeSelect';
import { ExcelButton } from '../shared/ExportExcelButton';
import { STATIC_BASE } from '../shared/apiBase';
import { qtyFmt } from '../shared/format';
import { errorDetail } from '../shared/apiError';

// Material Usage: per item, stock / open PO / open-MO requirement as of now, and
// what production used in the picked month. Self-fetches /stock/material-usage.

const fmtQty = qtyFmt(2);

type Row = {
    item_id: string;
    item_code: string;
    item_name: string;
    uom: string;
    category_name: string | null;
    qty_on_hand: number;
    qty_po_open: number;
    qty_used: number;
    qty_required: number;
};

const thisMonth = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

export default function MaterialUsageView() {
    const { t } = useLanguage();
    const { authFetch, categories = [], locations = [] } = useData();
    const { timezone } = useTimezone();
    const canExport = useUser().hasPermission('material_usage.export');
    const { showToast } = useToast();
    const API_BASE = useMemo(() => STATIC_BASE.replace(/\/api$/, '') + '/api', []);

    const [month, setMonth] = useState(thisMonth);
    const [categoryFilter, setCategoryFilter] = useState('');
    const catTree = useMemo(() => buildCategoryTree(categories || []), [categories]);
    const categoryParam = categoryFilter ? expandCategoryFilterValue(categories, categoryFilter).join(',') : '';
    // A location narrows Stock to what sits there and Used to what left it — e.g. the
    // raw material store's monthly outflow, for planning purchases.
    const [locationFilter, setLocationFilter] = useState('');
    const locTree = useMemo(() => buildLocationFilterTree(locations || []), [locations]);
    const locationParam = locationFilter ? expandLocationFilterValue(locations, locationFilter).join(',') : '';
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    useEffect(() => {
        const h = setTimeout(() => setSearch(searchInput.trim()), 300);
        return () => clearTimeout(h);
    }, [searchInput]);

    const [rows, setRows] = useState<Row[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    const params = useMemo(() => {
        const p = new URLSearchParams({ tz: timezone });
        if (month) p.set('month', month);
        if (search) p.set('search', search);
        if (categoryParam) p.set('category_id', categoryParam);
        if (locationParam) p.set('location_id', locationParam);
        return p.toString();
    }, [timezone, month, search, categoryParam, locationParam]);

    const fetchRows = useCallback(async () => {
        setLoading(true);
        setError('');
        try {
            const res = await authFetch(`${API_BASE}/stock/material-usage?${params}`);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            setRows((await res.json()).rows || []);
        } catch (e: any) {
            setError(e.message || 'Failed to load report');
            setRows([]);
        } finally {
            setLoading(false);
        }
    }, [API_BASE, authFetch, params]);
    useEffect(() => { fetchRows(); }, [fetchRows]);

    const [exporting, setExporting] = useState(false);
    const handleExport = async () => {
        setExporting(true);
        try {
            const res = await authFetch(`${API_BASE}/stock/material-usage/export?${params}`);
            if (!res.ok) { showToast(await errorDetail(res, 'Export failed'), 'danger'); return; }
            await saveResponse(res, `material-usage-${month}.xlsx`);
        } finally {
            setExporting(false);
        }
    };

    const { sorted, sort, toggle } = useSortable<Row>(rows, {
        item: r => r.item_code,
        category: r => r.category_name || '',
        on_hand: r => r.qty_on_hand,
        po_open: r => r.qty_po_open,
        used: r => r.qty_used,
        required: r => r.qty_required,
    });

    const monthLabel = month
        ? new Date(`${month}-01T00:00:00`).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
        : '';
    const COLS: { key: string; label: string; align?: 'right'; title?: string }[] = [
        { key: 'item', label: t('item') || 'Item' },
        { key: 'category', label: t('category') || 'Category' },
        { key: 'on_hand', label: 'Stock', align: 'right', title: locationFilter ? 'On hand now in the picked location' : 'On hand now, all locations' },
        { key: 'po_open', label: 'Open PO', align: 'right', title: 'Ordered on open purchase orders, not yet received' },
        { key: 'used', label: `${locationFilter ? 'Out' : 'Used'} ${monthLabel}`, align: 'right', title: locationFilter
            ? 'Left the picked location in the month: production draws there plus stock transferred or staged out, net of returns and reversals'
            : 'Drawn by production logs and packing materials in the month, net of voided logs' },
        { key: 'required', label: 'Required', align: 'right', title: 'Still needed by ongoing manufacturing orders (as in Booking Stock)' },
    ];

    const th: React.CSSProperties = lvThSticky({ borderRight: '1px solid #b0aa9c' });
    const td: React.CSSProperties = { padding: '4px 8px', fontFamily: xpFont, fontSize: '11px', borderRight: '1px solid #d8d4c8' };
    const num = (v: number, uom: string) => (
        <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap', color: v ? '#000' : '#bbb' }}>
            {v ? fmtQty(v) : '—'}{v ? <span style={{ fontSize: 9, color: '#999', marginLeft: 4 }}>{uom}</span> : null}
        </td>
    );

    return (
        <div className="fade-in" style={pageFillStyle}>
            <div style={{ ...sharedXpBevel(), display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
                <div style={sharedXpToolbar({ gap: '6px' })}>
                    <input type="month" style={xpInput({ width: 130 })} value={month} onChange={e => setMonth(e.target.value)} title="Month of usage" />
                    <TreeSelect options={catTree} value={categoryFilter} onChange={setCategoryFilter}
                        allowEmpty emptyLabel="All Categories" style={{ width: 170 }} />
                    <TreeSelect options={locTree} value={locationFilter} onChange={setLocationFilter}
                        allowEmpty emptyLabel="All Locations" style={{ width: 190 }} />
                    <SearchField value={searchInput} onChange={setSearchInput} placeholder="Search item..." width={200} />
                    <div style={{ flex: 1 }} />
                    <ToolbarCount>{rows.length} items</ToolbarCount>
                    <RefreshButton onClick={fetchRows} />
                    {canExport && <ExcelButton busy={exporting} disabled={!rows.length} onClick={handleExport} title="Every row shown" />}
                </div>

                <div style={{ ...scrollAreaStyle, background: '#ffffff' }}>
                    <ResizableTable data-cols="material-usage" style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                            <tr>
                                {COLS.map(c => (
                                    <SortableTh key={c.key} sort={sort} colKey={c.key} onSort={toggle}
                                        style={{ ...th, textAlign: c.align || 'left' }} title={c.title}>
                                        {c.label}
                                    </SortableTh>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {!loading && sorted.map((r, i) => (
                                <tr key={r.item_id} style={{ background: lvZebra(i), borderBottom: '1px solid #c0bdb5' }}>
                                    <td style={td}>
                                        <span style={{ fontWeight: 'bold', color: '#000' }}>{r.item_name}</span>
                                        <div style={{ fontSize: '10px', color: '#666', fontVariant: 'all-small-caps' }}>{r.item_code}</div>
                                    </td>
                                    <td style={td}>{r.category_name || <span style={{ color: '#999' }}>—</span>}</td>
                                    {num(r.qty_on_hand, r.uom)}
                                    {num(r.qty_po_open, r.uom)}
                                    {num(r.qty_used, r.uom)}
                                    {num(r.qty_required, r.uom)}
                                </tr>
                            ))}
                            {!loading && sorted.length === 0 && (
                                <TableEmpty colSpan={COLS.length}
                                    message={error || (categoryFilter ? 'No items in this category.' : 'No stock, purchase, usage or demand to show. Pick a category to list every item in it.')} />
                            )}
                            {loading && <TableSkeleton rows={SKEL_PAGE_ROWS} cols={COLS.length} />}
                        </tbody>
                    </ResizableTable>
                </div>
            </div>
        </div>
    );
}
