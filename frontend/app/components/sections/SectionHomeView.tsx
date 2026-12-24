'use client';

import { useEffect, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import { useLanguage } from '../../context/LanguageContext';
import { useTimezone } from '../../context/TimezoneContext';
import { xpFont, StatusChip, CodeChip, CODE_FONT, TableSkeleton } from '../shared/xpTheme';
import { NAV_SECTIONS, navLabel, NavSection } from '../shared/navConfig';
import { lvThead, lvZebra } from '../shared/listViewTheme';
import { TITLE_TONES, ShellWindow } from '../shared/shellTheme';
import UIWindow from '@bryanadamg/terras-ui/components/Window';
import { SkeletonValue } from '@bryanadamg/terras-ui/components/Skeleton';

// ─────────────────────────────────────────────────────────────────────────────
// Section Home — a focused mini-dashboard per sidebar section, off DataContext's
// feeds (its fetchData knows which ones each /sections/<key> needs). One framework component +
// a per-section builder; content is intentionally minimal for v1.
// Section identity (label/icon/accent) and quick links come from navConfig.
// ─────────────────────────────────────────────────────────────────────────────

type Tone = 'ok' | 'warn' | 'crit' | undefined;

// `value` undefined = not served to this role; `pending` = not answered yet. Neither is 0.
interface Kpi { label: string; value: number | string | undefined; pending?: boolean; tone?: Tone; tab?: string }
interface ListRow { code: string; primary: string; status?: string; right?: string }
interface SectionList { title: string; cols: string[]; rows: ListRow[]; pending?: boolean }
interface SectionData { kpis: Kpi[]; list: SectionList | null }

const SECTION_META: Record<string, NavSection> = Object.fromEntries(
  NAV_SECTIONS.map((s) => [s.key, s])
);

// Section accents are the shell's title-bar tones — same four hues, one source.
const ACCENT_GRAD: Record<string, string> = {
  blue:  TITLE_TONES.blue.background,
  green: TITLE_TONES.green.background,
  amber: TITLE_TONES.amber.background,
  grey:  TITLE_TONES.grey.background,
};

// ── Per-section content builder (client-side filter of loaded data) ───────────
function buildSection(key: string, d: any, tzDate: (v: string | Date) => string): SectionData {
  const items: any[]        = d.items || [];
  const locations: any[]    = d.locations || [];
  const stockEntries: any[] = d.stockEntries || [];
  const salesOrders: any[]  = d.salesOrders || [];
  const purchaseOrders: any[] = d.purchaseOrders || [];
  const samples: any[]      = d.samples || [];
  const partners: any[]     = d.partners || [];
  const mos: any[]          = d.manufacturingOrders?.length > 0 ? d.manufacturingOrders : (d.dashboardWorkOrders || []);
  const kpis: any           = d.dashboardKPIs || {};
  const summary: any        = d.dashboardSummary || null;
  const itemIndex: any      = d.itemIndex || {};
  const loading             = d.loading;
  // Whole-table figure off a list's status_counts; {} means the list was refused.
  const countOf = (counts: Record<string, number>, ...statuses: string[]) =>
    Object.keys(counts || {}).length ? statuses.reduce((n, s) => n + (counts[s] || 0), 0) : undefined;

  const nameOf = (id: string) =>
    itemIndex?.[String(id)]?.name || items.find((i: any) => i.id === id)?.name || id;
  const partnerName = (id: any) => partners.find((p: any) => String(p.id) === String(id))?.name || '';
  const byDateDesc = (a: any, b: any) =>
    new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime();
  const today = new Date();

  switch (key) {
    case 'sales': {
      // Whole-table counts: salesOrders itself is one server page.
      const open  = countOf(d.soStatusCounts, 'PENDING', 'PARTIAL');
      const ready = countOf(d.soStatusCounts, 'READY');
      const customers = partners.filter((p) => p.type === 'CUSTOMER' && p.active).length;
      // samples is one server page, never the whole table — the KPI is the only
      // correct source.
      const activeSamples = kpis.active_samples;
      const rows: ListRow[] = [...salesOrders].sort(byDateDesc).slice(0, 6).map((s) => ({
        code: s.code || s.id, primary: partnerName(s.partner_id ?? s.customer_id) || '—',
        status: s.status, right: s.created_at ? tzDate(s.created_at) : '',
      }));
      return {
        kpis: [
          { label: 'Open Orders',   value: open, pending: loading.salesOrders, tone: open ? 'warn' : 'ok', tab: 'sales-orders' },
          { label: 'Ready to Ship', value: ready, pending: loading.salesOrders, tone: ready ? 'ok' : undefined, tab: 'pick-lists' },
          { label: 'Customers',     value: customers, pending: loading.partners, tab: 'customers' },
          { label: 'Active Samples', value: activeSamples, pending: loading.dashboard, tab: 'samples' },
        ],
        list: { title: 'Recent Sales Orders', cols: ['Code', 'Customer', 'Status', 'Date'], rows, pending: loading.salesOrders },
      };
    }

    case 'procurement': {
      const openPO   = countOf(d.poStatusCounts, 'DRAFT', 'RECEIVING');
      const receiving = countOf(d.poStatusCounts, 'RECEIVING');
      const suppliers = partners.filter((p) => p.type === 'SUPPLIER' && p.active).length;
      const rows: ListRow[] = [...purchaseOrders].sort(byDateDesc).slice(0, 6).map((p) => ({
        code: p.code || p.id, primary: partnerName(p.partner_id ?? p.supplier_id) || '—',
        status: p.status, right: p.created_at ? tzDate(p.created_at) : '',
      }));
      return {
        kpis: [
          { label: 'Open POs',   value: openPO, pending: loading.purchaseOrders, tone: openPO ? 'warn' : 'ok', tab: 'purchase-orders' },
          { label: 'Receiving',  value: receiving, pending: loading.purchaseOrders, tab: 'purchase-orders' },
          { label: 'Suppliers',  value: suppliers, pending: loading.partners, tab: 'suppliers' },
        ],
        list: { title: 'Recent Purchase Orders', cols: ['Code', 'Supplier', 'Status', 'Date'], rows, pending: loading.purchaseOrders },
      };
    }

    case 'inventory': {
      const totalSkus = kpis.total_items;
      const lowStock  = kpis.low_stock;
      // Not stockBalance: that holds only the items some screen asked for.
      const totalQty  = summary?.warehouse_distribution?.reduce((s: number, w: any) => s + w.total_qty, 0);
      const locCount  = locations.length;
      const rows: ListRow[] = (summary?.recent_movements?.length
        ? summary.recent_movements.map((m: any) => ({
            code: '', primary: m.item_name, status: undefined,
            right: `${m.qty_change > 0 ? '+' : ''}${m.qty_change}`,
          }))
        : [...stockEntries].sort(byDateDesc).slice(0, 6).map((e: any) => ({
            code: '', primary: nameOf(e.item_id), status: undefined,
            right: `${e.qty_change > 0 ? '+' : ''}${e.qty_change}`,
          }))
      ).slice(0, 6);
      return {
        kpis: [
          { label: 'Total SKUs', value: totalSkus, pending: loading.dashboard, tab: 'inventory' },
          { label: 'Low Stock',  value: lowStock, pending: loading.dashboard, tone: lowStock > 0 ? 'crit' : 'ok', tab: 'inventory' },
          { label: 'Total Qty',  value: totalQty === undefined ? undefined : Math.round(totalQty).toLocaleString(), pending: loading.dashboard, tab: 'stock' },
          { label: 'Locations',  value: locCount, pending: loading.locations, tab: 'locations' },
        ],
        list: { title: 'Recent Movements', cols: ['Item', 'Qty'], rows, pending: loading.dashboard },
      };
    }

    case 'production': {
      const pendingMOs = loading.manufacturingOrders && mos.length === 0;
      // Counted off one server page of orders, so a longer list reads "12+".
      const more = d.pagination.woTotal > mos.length ? '+' : '';
      const active  = mos.filter((m) => m.status === 'IN_PROGRESS').length;
      const pending = mos.filter((m) => m.status === 'PENDING').length;
      const overdue = mos.filter((m) =>
        ['IN_PROGRESS', 'PENDING'].includes(m.status) &&
        m.target_end_date && new Date(m.target_end_date) < today).length;
      const rows: ListRow[] = mos
        .filter((m) => ['IN_PROGRESS', 'PENDING'].includes(m.status))
        .slice(0, 6).map((m) => ({
          code: m.code || m.id, primary: nameOf(m.item_id), status: m.status,
          right: m.target_end_date ? m.target_end_date.slice(0, 10) : '',
        }));
      return {
        kpis: [
          { label: 'Active',          value: `${active}${more}`, pending: pendingMOs, tone: 'ok', tab: 'manufacturing-orders' },
          { label: 'Pending',         value: `${pending}${more}`, pending: pendingMOs, tab: 'work-orders' },
          { label: 'Overdue',         value: `${overdue}${more}`, pending: pendingMOs, tone: overdue > 0 ? 'crit' : 'ok', tab: 'work-orders' },
          { label: 'Production Runs', value: d.pagination.prTotal, pending: loading.productionRuns, tab: 'production-runs' },
        ],
        list: { title: 'Active Manufacturing Orders', cols: ['Code', 'Product', 'Status', 'Target'], rows, pending: pendingMOs },
      };
    }

    case 'dyeing': {
      // Data-thin section: no dyeing-run / lab-dip / color state in DataContext.
      // v1 surfaces navigation only; richer metrics need backend endpoints.
      return { kpis: [], list: null };
    }

    case 'reports': {
      const movements = summary?.recent_movements?.length ?? stockEntries.length;
      return {
        kpis: [
          { label: 'Recent Movements', value: movements, pending: loading.stockEntries && !summary, tab: 'reports' },
        ],
        list: null,
      };
    }

    case 'administration': {
      return {
        kpis: [{ label: 'Audit Entries', value: d.pagination.auditTotal, pending: loading.auditLogs, tab: 'audit-logs' }],
        list: null,
      };
    }

    default:
      return { kpis: [], list: null };
  }
}

// ── Tone → color (classic) ────────────────────────────────────────────────────
const toneColor = (tone: Tone) =>
  tone === 'crit' ? '#cc0000' : tone === 'warn' ? '#c77800' : tone === 'ok' ? '#228822' : '#0058e6';

export default function SectionHomeView({ sectionKey }: { sectionKey: string }) {
  const data = useData();
  const { currentUser } = useUser();
  const router = useRouter();
  const { t } = useLanguage();
  const { formatDate: tzDate } = useTimezone();

  const meta = SECTION_META[sectionKey];
  const section = useMemo(() => buildSection(sectionKey, data, tzDate), [sectionKey, data, tzDate]);
  // Quick links mirror the sidebar's children for this section (navConfig).
  const links = useMemo(
    () => (meta ? meta.items.map((i) => ({ label: navLabel(t, i), tab: i.tab, icon: i.icon })) : []),
    [meta, t]
  );

  // The sidebar only prefetches on hover, which a tap or the keyboard skips.
  // fetchData dedupes by target, so a cold start costs no second round-trip.
  const { fetchData } = data;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (currentUser && meta) fetchData(`sections/${sectionKey}`); }, [currentUser, sectionKey]);

  // Unknown section → bounce to dashboard.
  useEffect(() => {
    if (!meta) router.replace('/dashboard');
  }, [meta, router]);
  if (!meta) return null;

  const go = (tab: string) => router.push(`/${tab}`);

  return (
    // In the same window every page sits in; Window.Body is the light pane, not the frame's beige.
    <ShellWindow fill="page" className="fade-in">
    <UIWindow.Body style={{ fontFamily: xpFont, fontSize: 11, padding: 4 }}>
      {/* title bar */}
      <div
        style={{
          background: ACCENT_GRAD[meta.accent], color: '#fff', fontWeight: 'bold', fontSize: 12,
          padding: '4px 8px', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 6,
          textShadow: '1px 1px 1px rgba(0,0,0,0.4)', border: `1px solid ${TITLE_TONES.blue.border}`,
        }}
      >
        <i className={`bi ${meta.icon}`} aria-hidden="true" />
        {` ${navLabel(t, meta)}`}
      </div>

      {/* KPI strip */}
      {section.kpis.length > 0 && (
        <div
          style={{ display: 'grid', gridTemplateColumns: `repeat(${section.kpis.length},1fr)`, gap: 4, marginBottom: 6 }}
        >
          {section.kpis.map((k, i) => (
            <div key={i}
              onClick={k.tab ? () => go(k.tab!) : undefined}
              style={{
                border: '2px solid', borderColor: '#dfdfdf #808080 #808080 #dfdfdf',
                background: '#f5f4ef', textAlign: 'center', padding: '6px 4px',
                cursor: k.tab ? 'pointer' : 'default',
              }}>
              <div style={{ fontSize: 22, fontWeight: 'bold', fontFamily: CODE_FONT, color: toneColor(k.tone), lineHeight: 1.1 }}>
                {k.pending ? <SkeletonValue width={36} height={16} /> : k.value ?? '—'}
              </div>
              <div style={{ fontSize: 8, color: '#444', textTransform: 'uppercase', letterSpacing: '0.5px', marginTop: 2 }}>
                {k.label}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* list panel */}
      {section.list && (
        <div style={{ border: '2px solid', borderColor: '#dfdfdf #808080 #808080 #dfdfdf', background: '#fff', marginBottom: 6 }}>
          <div style={{ ...lvThead(), padding: '3px 8px', fontWeight: 'bold', fontSize: 11 }}>
            {section.list.title}
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10 }}>
            <thead>
              <tr>{section.list.cols.map((c, i) => (
                <th key={i} style={{ background: 'linear-gradient(to bottom, #ffffff, #d4d0c8)', borderBottom: '1px solid #b0aaa0', padding: '3px 6px', textAlign: 'left' }}>{c}</th>
              ))}</tr>
            </thead>
            <tbody>
              {section.list.pending && <TableSkeleton rows={6} cols={section.list.cols.length} tdStyle={{ padding: '3px 6px', fontSize: 10 }} />}
              {!section.list.pending && section.list.rows.length === 0 && (
                <tr><td colSpan={section.list.cols.length} style={{ padding: '10px', textAlign: 'center', color: '#888', fontStyle: 'italic' }}>No records</td></tr>
              )}
              {!section.list.pending && section.list.rows.map((r, i) => (
                <tr key={i} style={{ background: lvZebra(i) }}>
                  {r.code !== '' && <td style={{ padding: '3px 6px' }}><CodeChip code={r.code} /></td>}
                  <td style={{ padding: '3px 6px' }}>{r.primary}</td>
                  {r.status !== undefined && <td style={{ padding: '3px 6px' }}><StatusChip status={r.status} /></td>}
                  {r.right !== undefined && <td style={{ padding: '3px 6px', textAlign: 'right' }}>{r.right}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* quick links */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
        {links.map((l) => (
          <button key={l.tab}
            onClick={() => go(l.tab)}
            style={{
              border: '2px solid', borderColor: '#dfdfdf #808080 #808080 #dfdfdf', background: '#ece9d8',
              padding: '5px 10px', fontFamily: xpFont, fontSize: 11, cursor: 'pointer',
              display: 'flex', alignItems: 'center', gap: 5, color: '#00309c',
            }}>
            <i className={`bi ${l.icon}`} aria-hidden="true" /> {l.label}
          </button>
        ))}
      </div>
    </UIWindow.Body>
    </ShellWindow>
  );
}
