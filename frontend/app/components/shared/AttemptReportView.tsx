'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useData } from '../../context/DataContext';
import { isoDate } from './format';
import { useTimezone } from '../../context/TimezoneContext';
import { useToast } from './Toast';
import { ShellWindow, RefreshButton } from './shellTheme';
import ExportExcelButton, { ExportColumn } from './ExportExcelButton';
import { DateRange } from '@bryanadamg/terras-ui/components/Field';
import { toolbar as sharedXpToolbar } from '@bryanadamg/terras-ui/styles';
import { API_BASE } from './apiBase';
import { lvTh, lvThead, lvRow, lvBtn, lvInput, lvLabel, lvSep, LvSectionCaption, LV_XP_FONT } from './listViewTheme';
import { SortableTh } from '@bryanadamg/terras-ui/components/Table';
import { StatusChip, TableBlockSkeleton, XPStatusBar, XPEmptyState, familyColor, familyTint, xpPanel, type StatusFamily, XP_BTN } from './xpTheme';
import { useSortable } from '@bryanadamg/terras-ui/components/Table';

/**
 * Attempt-grain report, shared by samples and lab dips.
 *
 * The client asks: over a date range, how many variants did we touch, how many times
 * did we run the process, how many times was a variant rejected, how many times
 * approved. Those are counts of logged transitions, so a variant rejected twice before
 * approval reads as 3 runs / 2 rejects / 1 approval. A variant's current status can
 * never answer that, which is why this view never derives numbers from a list — it
 * always reads the flow's own /report endpoint.
 */

export interface ReportTile { key: string; label: string; value: React.ReactNode; hint: string; family: StatusFamily }

export interface ReportColumn {
    key: string;
    label: string;
    width?: number;
    /** A run count: right-aligned, tinted, and a "—" at zero. */
    count?: StatusFamily;
    sort?: (r: any) => any;
    /** Text columns: the cell's content, hover title and any style on top of the base cell. */
    cell?: (r: any) => React.ReactNode;
    title?: (r: any) => string;
    style?: React.CSSProperties;
}

export interface AttemptReportConfig {
    /** "sample" / "lab dip", as it reads in messages. */
    noun: string;
    /** API path of the flow; the report is `<path>/report`. */
    path: string;
    grant: string;
    filePrefix: string;
    sheet: string;
    /** Summary groupings the endpoint accepts → the column heading. */
    groups: Record<string, string>;
    /** Group value → display text, where the endpoint returns a code. */
    groupValue?: (groupBy: string, label: string) => string;
    /** The one filter that differs per flow. */
    filter: { param: string; all: string; width: number; title?: string; options: { id: string; label: string }[] };
    /** Tiles before the approved / rejected / rate ones, and the one after them. */
    tiles: (totals: any) => ReportTile[];
    avgTile: (totals: any) => ReportTile;
    /** Run counts in the summary table, between Variants and Approved. */
    summaryCounts: { key: string; label: string; width: number }[];
    rowKey: string;
    /** The document code column, then everything between Customer and Rejected. */
    codeColumn: ReportColumn;
    columns: ReportColumn[];
    exportColumns: ExportColumn[];
    /** The runs part of the status bar: "12 processed". */
    runsText: (totals: any) => string;
}


const iso = isoDate;   // calendar-field formatting: toISOString() would shift the range by a day
const monthStart = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1); };

type Preset = 'month' | 'last30' | 'quarter' | 'year';

const presetRange = (p: Preset): [string, string] => {
    const today = new Date();
    if (p === 'month') return [iso(monthStart()), iso(today)];
    if (p === 'last30') { const from = new Date(); from.setDate(from.getDate() - 29); return [iso(from), iso(today)]; }
    if (p === 'quarter') {
        const q = Math.floor(today.getMonth() / 3) * 3;
        return [iso(new Date(today.getFullYear(), q, 1)), iso(today)];
    }
    return [iso(new Date(today.getFullYear(), 0, 1)), iso(today)];
};

// Scroll region under a section caption — both tables on this page own their scroll
// so neither can push the other off the window.
const SCROLL_BODY: React.CSSProperties = {
    flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden', background: '#ffffff',
};

const CODE_CELL: React.CSSProperties = { fontFamily: LV_XP_FONT, fontWeight: 'bold', color: familyColor('blue') };

/** One-line cell that ends in "…" instead of growing the row. */
export const ELLIPSIS: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** The small outlined tag after a variant name (REPEAT, YARN). */
export const ReportTag = ({ family, children }: { family: StatusFamily; children: React.ReactNode }) => (
    <span style={{ marginLeft: 5, fontSize: 9, padding: '0 3px', border: '1px solid', ...familyTint(family) }}>{children}</span>
);

export default function AttemptReportView({ config }: { config: AttemptReportConfig }) {
    const { noun, path, groups: groupLabels, filter } = config;
    const { authFetch, partners } = useData();
    const { formatDateTime: tzDateTime } = useTimezone();
    const { showToast } = useToast();

    const [[defFrom, defTo]] = useState<[string, string]>(() => presetRange('month'));
    const [dateFrom, setDateFrom] = useState(defFrom);
    const [dateTo, setDateTo] = useState(defTo);
    const [customerId, setCustomerId] = useState('');
    const [filterValue, setFilterValue] = useState('ALL');
    const [groupBy, setGroupBy] = useState('customer');
    const [report, setReport] = useState<any>(null);
    const [loading, setLoading] = useState(true);

    const customers = useMemo(
        () => (partners as any[]).filter((p: any) => p.type === 'CUSTOMER'),
        [partners],
    );

    // Filters change faster than the report returns; only the newest request may land.
    const loadGen = useRef(0);
    const load = useCallback(async () => {
        const gen = ++loadGen.current;
        setLoading(true);
        try {
            const qs = new URLSearchParams({ group_by: groupBy });
            if (dateFrom) qs.set('date_from', dateFrom);
            if (dateTo) qs.set('date_to', dateTo);
            if (customerId) qs.set('customer_id', customerId);
            if (filterValue !== 'ALL') qs.set(filter.param, filterValue);
            const res = await authFetch(`${API_BASE}/${path}/report?${qs.toString()}`);
            if (!res.ok) throw new Error(String(res.status));
            const body = await res.json();
            if (gen !== loadGen.current) return;
            setReport(body);
        } catch {
            if (gen !== loadGen.current) return;
            showToast(`Failed to load ${noun} report`, 'danger');
            setReport(null);
        } finally {
            if (gen === loadGen.current) setLoading(false);
        }
    }, [authFetch, dateFrom, dateTo, customerId, filterValue, filter.param, groupBy, noun, path, showToast]);

    useEffect(() => { load(); }, [load]);

    const totals = report?.totals ?? { variants: 0, requests: 0, approvals: 0, rejects: 0, approval_rate: 0 };
    const rows: any[] = report?.rows ?? [];
    const groups: any[] = report?.groups ?? [];

    const { codeColumn, columns } = config;
    const { sorted, sort, toggle } = useSortable(rows, {
        ...Object.fromEntries([codeColumn, ...columns].map(c => [c.key, c.sort ?? ((r: any) => r[c.key])])),
        customer_name: (r: any) => r.customer_name || '',
        rejects: (r: any) => r.rejects,
        approvals: (r: any) => r.approvals,
        status: (r: any) => r.status,
        last_event_at: (r: any) => r.last_event_at || '',
    }, { key: 'last_event_at', dir: -1 });

    const applyPreset = (p: Preset) => { const [f, t] = presetRange(p); setDateFrom(f); setDateTo(t); };

    // ── KPI tiles ────────────────────────────────────────────────────────────
    // Tones come from the shared five-family palette (familyTint/familyColor) — a
    // measurement carrying a health signal, same rule as the dashboard panels. No
    // per-view hex map.
    const tiles: ReportTile[] = [
        ...config.tiles(totals),
        { key: 'approvals', label: 'Approved', value: totals.approvals, hint: 'Times a variant was approved', family: 'green' },
        { key: 'rejects', label: 'Rejected', value: totals.rejects, hint: 'Times a variant was rejected (a reopened variant can be rejected again)', family: 'red' },
        { key: 'rate', label: 'Approval Rate', value: `${totals.approval_rate}%`, hint: 'Approvals as a share of decided attempts (approved + rejected)', family: 'green' },
        config.avgTile(totals),
    ];

    const KpiTiles = () => (
        <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 8, flexShrink: 0,
            padding: '6px 8px',
            ...(xpPanel({ borderBottom: '1px solid #a0988c' })),
        }}>
            {tiles.map(tile => {
                const tint = familyTint(tile.family);
                return (
                    <div
                        key={tile.key}
                        title={tile.hint}
                        style={{
                            background: tint.background, border: `1px solid ${tint.borderColor}`,
                            boxShadow: 'inset 1px 1px 0 #ffffff', padding: '5px 8px',
                            fontFamily: LV_XP_FONT,
                        }}
                    >
                        <div style={{ fontSize: 10, textTransform: 'uppercase', letterSpacing: 0.4, color: tint.color, opacity: 0.85 }}>
                            {tile.label}
                        </div>
                        <div style={{ fontSize: 18, fontWeight: 'bold', color: tint.color, lineHeight: 1.2 }}>
                            {tile.value}
                        </div>
                    </div>
                );
            })}
        </div>
    );

    // ── Filters ──────────────────────────────────────────────────────────────
    // One flat row. `lvLabel` is a block-level form label (marginBottom, display:block);
    // inline it here so a caption sits *beside* its field instead of pushing the row
    // taller, and drop the toolbar gradient so the bar reads as a flat strip.
    const inlineLabel: React.CSSProperties = {
        ...lvLabel(), display: 'inline-block', marginBottom: 0, whiteSpace: 'nowrap',
    };

    const Filters = () => (
        <div style={sharedXpToolbar({ padding: '5px 8px', gap: 5 })}>
            <DateRange from={dateFrom} to={dateTo} onChange={(from, to) => { setDateFrom(from); setDateTo(to); }} />

            <div style={lvSep()} />
            {([['month', 'This Month'], ['last30', 'Last 30 Days'], ['quarter', 'This Quarter'], ['year', 'This Year']] as [Preset, string][]).map(([p, label]) => (
                <button key={p} type="button" onClick={() => applyPreset(p)}
                    style={lvBtn()} className={XP_BTN}>{label}</button>
            ))}

            <div style={lvSep()} />
            <select value={customerId} onChange={e => setCustomerId(e.target.value)}
                style={lvInput({ width: 168 })}>
                <option value="">All Customers</option>
                {customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select value={filterValue} onChange={e => setFilterValue(e.target.value)}
                style={lvInput({ width: filter.width })} title={filter.title}>
                <option value="ALL">{filter.all}</option>
                {filter.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
            <select value={groupBy} onChange={e => setGroupBy(e.target.value)}
                style={lvInput({ width: 132 })}
                title="Summary grouping">
                {Object.entries(groupLabels).map(([key, label]) => <option key={key} value={key}>By {label}</option>)}
            </select>

            <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={inlineLabel}>
                    <b>{rows.length}</b> variant rows
                </span>
                <RefreshButton onClick={load} />
                <ExportExcelButton grant={config.grant} filename={`${config.filePrefix}_${dateFrom || 'all'}_${dateTo || 'all'}`}
                    sheet={config.sheet} rows={sorted} disabled={!rows.length} columns={config.exportColumns} />
            </div>
        </div>
    );

    // ── Summary table (grouped) ──────────────────────────────────────────────
    // Capped scroll region: the group list grows with the customer/category count,
    // and unbounded it ate the whole window and squeezed the variant table below it
    // down to a two-row sliver.
    const SummaryTable = () => (
        <div style={{ display: 'flex', flexDirection: 'column', flexShrink: 0, maxHeight: '32%', minHeight: 92 }}>
            <LvSectionCaption icon="bi-bar-chart-steps" right={`${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`}>
                Summary by {groupLabels[groupBy]}
            </LvSectionCaption>
            <div style={SCROLL_BODY}>
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                    <thead style={lvThead()}>
                        <tr>
                            <th style={lvTh()}>{groupLabels[groupBy]}</th>
                            <th style={{ ...lvTh(), width: 90, textAlign: 'right' }}>Variants</th>
                            {config.summaryCounts.map(c => (
                                <th key={c.key} style={{ ...lvTh(), width: c.width, textAlign: 'right' }}>{c.label}</th>
                            ))}
                            <th style={{ ...lvTh(), width: 90, textAlign: 'right' }}>Approved</th>
                            <th style={{ ...lvTh(), width: 90, textAlign: 'right' }}>Rejected</th>
                            <th style={{ ...lvTh(), width: 110, textAlign: 'right', borderRight: 'none' }}>Approval %</th>
                        </tr>
                    </thead>
                    <tbody>
                        {groups.map((g: any, i: number) => (
                            <tr key={g.label} style={lvRow(i)}>
                                <td style={{ padding: '3px 8px', fontFamily: LV_XP_FONT, fontSize: 11, fontWeight: 'bold' }}>
                                    {config.groupValue?.(groupBy, g.label) ?? g.label}
                                </td>
                                <td style={{ padding: '3px 8px', textAlign: 'right', fontSize: 11 }}>{g.variants}</td>
                                {config.summaryCounts.map(c => (
                                    <td key={c.key} style={{ padding: '3px 8px', textAlign: 'right', fontSize: 11 }}>{g[c.key]}</td>
                                ))}
                                <td style={{ padding: '3px 8px', textAlign: 'right', fontSize: 11, color: familyColor('green'), fontWeight: 'bold' }}>{g.approvals}</td>
                                <td style={{ padding: '3px 8px', textAlign: 'right', fontSize: 11, color: familyColor('red'), fontWeight: 'bold' }}>{g.rejects}</td>
                                <td style={{ padding: '3px 8px', textAlign: 'right', fontSize: 11 }}>{g.approval_rate}%</td>
                            </tr>
                        ))}
                        {!groups.length && (
                            <tr><td colSpan={summaryCols} style={{ textAlign: 'center', padding: 14, fontSize: 11, fontStyle: 'italic', color: '#666' }}>
                                No activity in this range
                            </td></tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );

    // ── Variant table ────────────────────────────────────────────────────────
    const th = (colKey: string, label: string, width?: number, align?: 'right') => (
        <SortableTh key={colKey} sort={sort} colKey={colKey} onSort={toggle} style={{ ...lvTh(), width, textAlign: align }}>
            {label}
        </SortableTh>
    );

    const countCell = (n: number, tone: string, key?: string) => (
        <td key={key} style={{ padding: '3px 8px', textAlign: 'right', fontFamily: LV_XP_FONT, fontSize: 11 }}>
            {n > 0
                ? <span style={{ color: tone, fontWeight: 'bold' }}>{n}{n > 1 ? '×' : ''}</span>
                : <span style={{ color: '#aaa' }}>—</span>}
        </td>
    );

    const textCell = (c: ReportColumn, r: any) => (
        <td key={c.key} title={c.title?.(r)} style={{ padding: '3px 8px', fontSize: 11, ...c.style }}>
            {c.cell ? c.cell(r) : r[c.key]}
        </td>
    );

    const VariantTable = () => (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 150 }}>
            <LvSectionCaption icon="bi-list-ul" right={`${sorted.length} ${sorted.length === 1 ? 'row' : 'rows'}`}>
                Variant Detail
            </LvSectionCaption>
            <div style={SCROLL_BODY}>
                <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                    <thead style={lvThead()}>
                        <tr>
                            {th(codeColumn.key, codeColumn.label, codeColumn.width)}
                            {th('customer_name', 'Customer', 150)}
                            {columns.map(c => th(c.key, c.label, c.width, c.count ? 'right' : undefined))}
                            {th('rejects', 'Rejected', 90, 'right')}
                            {th('approvals', 'Approved', 90, 'right')}
                            {th('status', 'Now', 110)}
                            {th('last_event_at', 'Last Activity', 140)}
                        </tr>
                    </thead>
                    <tbody>
                        {sorted.map((r: any, i: number) => (
                            <tr key={r[config.rowKey]} style={lvRow(i)}>
                                {textCell({ ...codeColumn, style: CODE_CELL }, r)}
                                <td style={{ padding: '3px 8px', fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.customer_name || ''}>
                                    {r.customer_name || '—'}
                                </td>
                                {columns.map(c => c.count ? countCell(r[c.key], familyColor(c.count), c.key) : textCell(c, r))}
                                {countCell(r.rejects, familyColor('red'))}
                                {countCell(r.approvals, familyColor('green'))}
                                <td style={{ padding: '3px 8px' }}><StatusChip status={r.status} tint /></td>
                                <td style={{ padding: '3px 8px', fontSize: 10, color: '#555' }}>
                                    {r.last_event_at ? tzDateTime(r.last_event_at) : '—'}
                                </td>
                            </tr>
                        ))}
                        {!sorted.length && !loading && (
                            <tr><td colSpan={variantCols} style={{ padding: 0 }}>
                                <XPEmptyState flat message={`No ${noun} activity in this date range`} icon="bi-graph-up" />
                            </td></tr>
                        )}
                    </tbody>
                </table>
            </div>
        </div>
    );

    const summaryCols = 5 + config.summaryCounts.length;
    const variantCols = 6 + columns.length;
    const rangeLabel = `${dateFrom || 'start'} → ${dateTo || 'today'}`;

    return (
        <ShellWindow fill="page" className="fade-in">
            {/* Called, not mounted: as components they would be new types each render, so the
                date inputs would lose focus mid-typing and the tables their scroll. */}
            {Filters()}
            {KpiTiles()}
            {/* Same column counts as the two tables, so the
                report lands in the skeleton's columns instead of replacing it. */}
            {loading && !report
                ? <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                    <TableBlockSkeleton cols={summaryCols} rows={4} />
                    <TableBlockSkeleton cols={variantCols} rows={10} />
                </div>
                : <>{SummaryTable()}{VariantTable()}</>}
            <XPStatusBar right={`Range ${rangeLabel}`}>
                {totals.requests} requests · {totals.variants} variants · {config.runsText(totals)} · {totals.approvals} approved · {totals.rejects} rejected
            </XPStatusBar>
        </ShellWindow>
    );
}
