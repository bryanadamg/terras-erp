'use client';

import { useState, useMemo } from 'react';
import { CodeChip, CODE_FONT, SkeletonValue } from '../shared/xpTheme';
import { SearchField } from '../shared/shellTheme';
import { Count as ToolbarCount } from '@bryanadamg/terras-ui/components/Window';
import { MobileCaption, MobileList, MobileRow } from '@bryanadamg/terras-ui/components/MobileList';
import { EmptyState } from '@bryanadamg/terras-ui/components/EmptyState';
import { ListSkeleton } from '@bryanadamg/terras-ui/components/Skeleton';

interface StockEntry {
    item_id: string;
    location_id: string;
    qty: string | number;
    attribute_value_ids?: string[];
}

interface MobileStockViewProps {
    items: any[];
    locations: any[];
    stockBalance: StockEntry[];
    loading: boolean;
}

export default function MobileStockView({ items, locations, stockBalance, loading }: MobileStockViewProps) {
    const [search, setSearch] = useState('');
    const [expandedItem, setExpandedItem] = useState<string | null>(null);

    const getLocationName = (id: string) => locations.find((l: any) => l.id === id)?.name || id;

    const stockByItem = useMemo(() => {
        const map = new Map<string, { item: any; total: number; entries: StockEntry[] }>();

        for (const item of (items || [])) {
            const entries = (stockBalance || []).filter((b: StockEntry) => String(b.item_id) === String(item.id));
            const total = entries.reduce((s, e) => s + parseFloat(String(e.qty) || '0'), 0);
            map.set(item.id, { item, total, entries });
        }

        return Array.from(map.values())
            .filter(({ entries }) => entries.length > 0)
            .sort((a, b) => {
                if (a.total <= 0 && b.total > 0) return -1;
                if (a.total > 0 && b.total <= 0) return 1;
                return a.item.name.localeCompare(b.item.name);
            });
    }, [items, stockBalance]);

    const filtered = useMemo(() => {
        if (!search.trim()) return stockByItem;
        const q = search.trim().toUpperCase();
        return stockByItem.filter(({ item }) =>
            item.name.toUpperCase().includes(q) ||
            (item.sku || '').toUpperCase().includes(q)
        );
    }, [stockByItem, search]);

    const outOfStock = stockByItem.filter(r => r.total <= 0).length;

    const qtyColor = (qty: number): string => {
        if (qty <= 0)  return '#cc0000';
        if (qty < 10)  return '#b8860b';
        return '#1a4a8a';
    };

    return (
        <div style={{ padding: '0 12px 12px' }}>
            <MobileCaption
                right={outOfStock > 0 && (
                    <span style={{ color: '#cc0000' }}>{outOfStock} out of stock</span>
                )}
            >
                <i className="bi bi-box-seam-fill" style={{ marginRight: 5 }} aria-hidden="true" />Stock Balances
            </MobileCaption>

            {/* Search: same control the desktop list views use */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                    <SearchField value={search} onChange={setSearch} placeholder="Search item or SKU..." style={{ width: '100%' }} />
                </div>
                <ToolbarCount>{loading ? <SkeletonValue width={48} /> : `${filtered.length} items`}</ToolbarCount>
            </div>

            {loading ? (
                <MobileList><ListSkeleton rows={8} padding="12px" /></MobileList>
            ) : filtered.length === 0 ? (
                <MobileList><EmptyState message="No items found" /></MobileList>
            ) : (
                <MobileList>
                    {filtered.map(({ item, total, entries }) => {
                        const isExpanded = expandedItem === item.id;
                        return (
                            <div key={item.id}>
                                <MobileRow
                                    onClick={() => setExpandedItem(isExpanded ? null : item.id)}
                                    chevron={false}
                                    style={{ borderLeft: `4px solid ${qtyColor(total)}` }}
                                    title={item.name}
                                    meta={(item.sku || total <= 0) ? <>
                                        {item.sku && (
                                            <CodeChip code={item.sku} tier={2} style={{ fontSize: 10, marginRight: 6 }} />
                                        )}
                                        {total <= 0 && (
                                            <span style={{ fontSize: 10, color: '#cc0000', fontWeight: 'bold' }}>
                                                <i className="bi bi-exclamation-triangle-fill" style={{ marginRight: 3 }} />OUT OF STOCK
                                            </span>
                                        )}
                                    </> : undefined}
                                    trail={<>
                                        <div style={{ textAlign: 'right' }}>
                                            <div style={{ fontFamily: CODE_FONT, fontSize: 20, fontWeight: 'bold', color: qtyColor(total), lineHeight: 1 }}>
                                                {total % 1 === 0 ? total : total.toFixed(2)}
                                            </div>
                                            <div style={{ fontSize: 10, color: 'var(--terras-mobile-text-3, #6b7486)', textAlign: 'right' }}>
                                                {item.uom || 'units'}
                                            </div>
                                        </div>
                                        <i className={`bi bi-chevron-${isExpanded ? 'up' : 'down'}`} style={{ fontSize: 12, color: 'var(--terras-mobile-text-3, #6b7486)' }} />
                                    </>}
                                />

                                {/* Location breakdown */}
                                {isExpanded && (
                                    <div style={{ borderTop: '1px solid var(--terras-mobile-row-rule, #eef1f6)', background: 'var(--terras-mobile-ground, #f2f5fb)' }}>
                                        {entries.length === 0 ? (
                                            <div style={{ padding: '8px 12px', fontSize: 11, color: 'var(--terras-mobile-text-3, #6b7486)' }}>No location data</div>
                                        ) : (
                                            entries.map((entry, i) => (
                                                <div
                                                    key={i}
                                                    style={{
                                                        display: 'flex',
                                                        justifyContent: 'space-between',
                                                        alignItems: 'center',
                                                        padding: '7px 12px 7px 18px',
                                                        borderBottom: i < entries.length - 1 ? '1px solid var(--terras-mobile-row-rule, #eef1f6)' : 'none',
                                                    }}
                                                >
                                                    <div>
                                                        <div style={{ fontSize: 12, color: 'var(--terras-mobile-text-2, #4b5568)' }}>
                                                            <i className="bi bi-geo-alt-fill" style={{ marginRight: 4, color: 'var(--terras-mobile-text-3, #6b7486)', fontSize: 10 }} />
                                                            {getLocationName(entry.location_id)}
                                                        </div>
                                                        {(entry.attribute_value_ids || []).length > 0 && (
                                                            <div style={{ fontSize: 10, color: 'var(--terras-mobile-text-3, #6b7486)', marginTop: 1 }}>
                                                                {entry.attribute_value_ids!.length} variant attribute{entry.attribute_value_ids!.length > 1 ? 's' : ''}
                                                            </div>
                                                        )}
                                                    </div>
                                                    <div style={{ fontFamily: CODE_FONT, fontSize: 14, fontWeight: 'bold', color: qtyColor(parseFloat(String(entry.qty))) }}>
                                                        {parseFloat(String(entry.qty)) % 1 === 0
                                                            ? parseFloat(String(entry.qty))
                                                            : parseFloat(String(entry.qty)).toFixed(2)}
                                                    </div>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </MobileList>
            )}
        </div>
    );
}
