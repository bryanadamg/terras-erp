'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { usePathname } from 'next/navigation';
import { useUser } from './UserContext';
import { readMasterCache, updateMasterCache } from './masterCache';
import { useToast } from '../components/shared/Toast';
import { usePageState, useDebouncedSearch } from './usePaginatedList';
import { type SortState } from '@bryanadamg/terras-ui/components/Table';
import { API_BASE } from '../components/shared/apiBase';
import { authedFetch, getAccessToken, refreshAccessToken } from '../components/shared/authToken';


// requestType -> the domain key views read via useData().loading.*
const LOADING_KEY: Record<string, string> = {
    items: 'items', boms: 'boms', 'manufacturing-orders': 'manufacturingOrders',
    // The dashboard pulls the same domain under its own slim request type, into
    // its own slice (`dashboardWorkOrders`), so it gets its own flag. Sharing
    // `manufacturingOrders` marked the MO list loaded while that list was still
    // `[]` — every cold start lands on /dashboard, so the MO page then opened on
    // "No Manufacturing Orders yet." instead of its skeleton.
    'manufacturing-orders-slim': 'dashboardWorkOrders',
    // The four dashboard payloads share one flag. The view can't tell "this role
    // has no sales" from "the fetch hasn't landed" — both are an absent object —
    // and it drops the panel on the first reading, so it needs to be told which
    // one it is looking at.
    kpis: 'dashboard', 'dashboard-summary': 'dashboard',
    'production-runs': 'productionRuns', 'stock-ledger': 'stockEntries',
    'sales-orders': 'salesOrders', 'purchase-orders': 'purchaseOrders', samples: 'samples',
    'audit-logs': 'auditLogs', partners: 'partners',
    locations: 'locations', attributes: 'attributes', categories: 'categories', uoms: 'uoms',
    'work-centers': 'workCenters', operations: 'operations',
};

// One entry of the full item index (/items/lookup — EVERY item, not the paginated
// `items` page). attribute_ids/variant_type are here so variant-aware UI (the BOM
// designer's Colors/Combo dropdowns) works for items outside the current page.
// category_path is here for the same reason — goods receipt classifies a PO line
// (Cones vs Drums) by category, and PO lines routinely point at off-page items.
export interface ItemIndexEntry {
    name: string;
    code: string;
    uom?: string;
    lot_tracked?: boolean;
    ends?: number | null;
    variant_type?: string | null;
    attribute_ids?: string[];
    category_id?: string | null;
    category_path?: string[];
}

// Kinds of debounced live (WebSocket) event a page can be told about. One alias
// so adding a kind can't leave the queue, the buffer, and the subscriber
// signature disagreeing — which is exactly what a bare repeated union did.
export type LiveKind = 'production' | 'kpi' | 'stock' | 'weaving' | 'dyeing' | 'bom' | 'sales' | 'metadata';

/**
 * Every event type the backend can broadcast. `EVENT_PERMISSIONS` in
 * backend/app/core/ws_events.py is the source of truth — it also decides which
 * users may RECEIVE each one, and denies any type it doesn't list, so a new
 * event has to be registered there or it reaches nobody. A pytest
 * (tests/test_ws_event_registry.py) asserts that map matches the broadcast call
 * sites in both directions; this union is the client-side mirror of it.
 *
 * Five types are listed but deliberately not handled below yet: PACKING_UPDATE,
 * PICK_LIST_UPDATE, SHIPMENT_UPDATE, COLOR_UPDATE and COMBO_UPDATE. Those pages
 * own their own paginated lists and reload off their own mutations, so nothing
 * reads them today. Wiring one up is adding a `case`, not adding a type.
 */
export type LiveEventType =
    | 'MANUFACTURING_ORDER_UPDATE'
    | 'WORK_ORDER_UPDATE'
    | 'PRODUCTION_RUN_UPDATE'
    | 'WEAVING_RUN_UPDATE'
    | 'DYEING_RUN_UPDATE'
    | 'STOCK_UPDATE'
    | 'QUARANTINE_UPDATE'
    | 'SALES_ORDER_UPDATE'
    | 'PACKING_UPDATE'
    | 'PICK_LIST_UPDATE'
    | 'SHIPMENT_UPDATE'
    | 'BOM_UPDATE'
    | 'COLOR_UPDATE'
    | 'COMBO_UPDATE'
    | 'KPI_UPDATE'
    | 'MASTER_DATA_UPDATE'
    | 'PRINT_TEMPLATE_UPDATE';

/**
 * Which live kinds DataContext itself refetches for a given route.
 *
 * ONE table, two readers: `flushLive` guards its refetch branches on it, and the
 * WebSocket subscribe frame is built from it. They used to be the same set of
 * `path.startsWith(...)` conditions written out twice, which is a divergence
 * waiting to happen — a route added to one and not the other either refetches
 * data it never receives, or receives events it never acts on.
 *
 * Subscribers (`subscribeLiveEvents`) add their own kinds on top; 'weaving' and
 * 'dyeing' are only ever reached that way, since no DataContext-owned domain
 * reads either.
 */
export const routeLiveKinds = (path: string): Set<LiveKind> => {
    const onDashboard = path === '/' || path.startsWith('/dashboard');
    const onMO = path.startsWith('/manufacturing-orders');
    const onPR = path.startsWith('/production-runs');
    const kinds = new Set<LiveKind>();
    if (onMO || onPR || onDashboard) kinds.add('production');
    if (onDashboard) kinds.add('kpi');
    if (path.startsWith('/stock') || path.startsWith('/booking-stock') || onMO || onPR || onDashboard) kinds.add('stock');
    // `/manufacturing` deliberately also matches `/manufacturing-orders`.
    if (path.startsWith('/manufacturing') || onPR || path.startsWith('/sales-orders')) kinds.add('bom');
    if (path.startsWith('/sales-orders')) kinds.add('sales');
    return kinds;
};

/**
 * Apply a MANUFACTURING_ORDER_UPDATE to one MO node and its subtree.
 *
 * Completion events carry the new totals (`qty_completed_total`,
 * `qty_rejected_total`, and the same pair for the WO that logged), which is
 * exactly what the board's progress bars read — so the row can move the moment
 * the event lands instead of waiting out the 800ms debounce and a full MO-tree
 * refetch. The refetch still follows and stays the source of truth.
 *
 * Returns the SAME object when nothing matched, so React skips re-rendering the
 * branches this event didn't touch.
 */
const patchMoNode = (mo: any, d: any): any => {
    let next = mo;

    if (mo.id === d.mo_id) {
        next = { ...mo };
        if (d.status) next.status = d.status;
        if (d.qty_completed_total != null) next.qty_completed_total = d.qty_completed_total;
        if (d.qty_rejected_total != null) next.qty_rejected_total = d.qty_rejected_total;
    }

    if (d.wo_id && Array.isArray(next.work_orders) && next.work_orders.some((w: any) => w.id === d.wo_id)) {
        next = {
            ...next,
            work_orders: next.work_orders.map((w: any) => w.id !== d.wo_id ? w : {
                ...w,
                status: d.wo_status ?? w.status,
                qty_completed_total: d.wo_qty_completed_total ?? w.qty_completed_total,
                qty_rejected_total: d.wo_qty_rejected_total ?? w.qty_rejected_total,
            }),
        };
    }

    const kids = next.child_mos;
    if (Array.isArray(kids) && kids.length) {
        const patched = kids.map((c: any) => patchMoNode(c, d));
        if (patched.some((c: any, i: number) => c !== kids[i])) next = { ...next, child_mos: patched };
    }

    return next;
};

/** Rows per page of the server-paginated samples list (shared with SampleRequestView). */
export const SAMPLE_PAGE_SIZE = 50;

/** Server-side query for the samples list — filters live on the backend now. */
export interface SampleQuery {
    page?: number;
    search?: string;
    status?: string;
    /** `Sample Category` attribute value id — filtering by id survives a rename. */
    categoryValueId?: string;
    createdFrom?: string;
    createdTo?: string;
    /** Deep-link target: the server returns whichever page contains this row. */
    focusId?: string;
    /** Narrow to rows this user hasn't read since their last edit. */
    unreadOnly?: boolean;
}

export interface SamplesMeta {
    total: number;
    unread: number;
    /** Color-grain tallies over the whole filtered set, not the page. */
    colorStats: Record<string, number>;
    page: number;
}

export interface BomKeys { ids?: string[]; itemIds?: string[] }

interface DataContextType {
    items: any[];
    locations: any[];
    attributes: any[];
    categories: any[];
    uoms: any[];
    sizes: any[];
    /** Full BOMs fetched so far — only what a screen asked for via ensureBoms. */
    boms: any[];
    /** Slim BOMs (id/code/item/attrs/sizes, no lines/operations) fetched so far via ensureBomsLookup. */
    bomsLookup: any[];
    manufacturingOrders: any[];
    productionRuns: any[];
    stockEntries: any[];
    /** Lean balance rows for the items asked for via ensureStock — never the whole plant. */
    stockBalance: any[];
    workCenters: any[];
    operations: any[];
    salesOrders: any[];
    /** All-time {status: count} — not scoped to the active list filter, for status-bar summaries. */
    soStatusCounts: Record<string, number>;
    purchaseOrders: any[];
    /** All-time {status: count} — not scoped to the active list filter, for status-bar summaries. */
    poStatusCounts: Record<string, number>;
    samples: any[];
    samplesMeta: SamplesMeta;
    auditLogs: any[];
    partners: any[];
    dashboardKPIs: any;
    dashboardSummary: any;
    dashboardWorkOrders: any[];
    itemIndex: Record<string, ItemIndexEntry>;
    companyProfile: any;
    /**
     * Client-edited print layouts (one row per customised doc type; absent = the
     * built-in default applies). Master data: tiny, and any page can open a print
     * modal, so it loads with the rest of the master set rather than per-route.
     */
    printTemplates: any[];
    refreshPrintTemplates: () => Promise<void>;
    wsStatus: 'connecting' | 'open' | 'closed';

    // True until the domain's first fetch attempt (success or failure) resolves.
    // Views gate their empty-state message on this so "no data yet" never
    // flashes as "there is no data" before the request completes.
    loading: {
        items: boolean; boms: boolean; manufacturingOrders: boolean; productionRuns: boolean;
        stockBalance: boolean; stockEntries: boolean; salesOrders: boolean; purchaseOrders: boolean;
        samples: boolean; auditLogs: boolean; partners: boolean; dashboard: boolean;
        dashboardWorkOrders: boolean;
        locations: boolean; attributes: boolean; categories: boolean; uoms: boolean;
        workCenters: boolean; operations: boolean;
    };

    /**
     * Measured progress of the initial data load: `done` responses out of
     * `total` requests actually issued. `total === 0` means no tracked load is
     * running — every later fetch is too small to be worth a determinate bar.
     */
    loadProgress: { done: number; total: number };

    // Pagination & Search State
    pagination: {
        itemPage: number; setItemPage: (p: number) => void; itemTotal: number;
        woPage: number; setWoPage: (p: number) => void; woTotal: number;
        prPage: number; setPrPage: (p: number) => void; prTotal: number;
        auditPage: number; setAuditPage: (p: number) => void; auditTotal: number;
        reportPage: number; setReportPage: (p: number) => void; reportTotal: number;
        soPage: number; setSoPage: (p: number) => void; soTotal: number;
        poPage: number; setPoPage: (p: number) => void; poTotal: number;
        moSearch: string; setMoSearch: (s: string) => void;
        /** '' = all, 'with' = tied to a sales order (directly or via its run), 'without' = to stock. */
        moSoFilter: string; setMoSoFilter: (v: string) => void;
        /** '' = every status, else one MO status. */
        moStatusFilter: string; setMoStatusFilter: (v: string) => void;
        prSearch: string; setPrSearch: (s: string) => void;
        /** '' = all, 'with' = has a Sales Order, 'without' = made to stock. */
        prSoFilter: string; setPrSoFilter: (v: string) => void;
        /** '' = all, 'complete' = every MO done, 'incomplete' = still running. */
        prProgressFilter: string; setPrProgressFilter: (v: string) => void;
        pageSize: number;
    };

    filters: {
        itemSearch: string; setItemSearch: (s: string) => void;
        categoryL1: string; setCategoryL1: (c: string) => void;
        categoryL2: string; setCategoryL2: (c: string) => void;
        categoryL3: string; setCategoryL3: (c: string) => void;
        auditType: string; setAuditType: (t: string) => void;
        /** PO number / customer PO ref text filter, live-input echo. */
        soSearch: string; setSoSearch: (s: string) => void;
        soCustomerSearch: string; setSoCustomerSearch: (s: string) => void;
        soStatusFilter: string; setSoStatusFilter: (s: string) => void;
        /**
         * SO list column sort. Lives here, not in the view, because the fetch does:
         * the list is windowed, so sorting has to travel with the page request.
         */
        soSort: SortState; setSoSort: (s: SortState) => void;
        /** PO number / supplier name text filter, live-input echo. */
        poSearch: string; setPoSearch: (s: string) => void;
        poStatusFilter: string; setPoStatusFilter: (s: string) => void;
    };

    /**
     * The /sales-orders query string for the active filters + sort. Use this instead
     * of rebuilding the filter block at a call site — see the definition for why.
     */
    soQuery: (page: number, opts?: { uncapped?: boolean }) => string;

    fetchData: (targetTab?: string) => Promise<void>;
    refreshManufacturing: () => Promise<void>;
    refreshPurchaseOrders: () => Promise<void>;
    refreshSalesOrders: () => Promise<void>;
    /** Server-paginated samples fetch; omit the query to replay the last one. */
    /** Resolves true only when this call's response was the one applied. */
    loadSamples: (q?: SampleQuery) => Promise<boolean>;
    refreshSamples: () => Promise<boolean>;
    refreshItemMetadata: () => Promise<void>;
    refreshRouting: () => Promise<void>;
    /**
     * Fetch the BOMs a screen shows — by id, and/or every BOM of the given produced
     * items — into `boms` (full) or `bomsLookup` (slim). Each key is fetched once;
     * resolves with the held BOMs matching the request once they have landed.
     */
    ensureBoms: (keys: BomKeys) => Promise<any[]>;
    ensureBomsLookup: (keys: BomKeys) => Promise<any[]>;
    /** Fetch the stock-balance rows of these items into `stockBalance` (once per item). */
    ensureStock: (itemIds: string[]) => Promise<void>;
    handleTabHover: (tab: string) => void;
    authFetch: (url: string, options?: any) => Promise<Response>;
    subscribeLiveEvents: (kinds: LiveKind[], fn: (kind: LiveKind) => void) => () => void;
}

const DataContext = createContext<DataContextType | undefined>(undefined);

/**
 * Merge a slice into the cached master data, keeping the existing timestamp.
 * Targeted refreshers write through as well as `fetchData` — a refresher that
 * updates only React state leaves the cache serving its stale copy on the next
 * page load, which is exactly how saved print templates stopped reaching the floor.
 */
function patchMasterCache(patch: Record<string, any>) {
    updateMasterCache(prev => prev && { timestamp: prev.timestamp, data: { ...prev.data, ...patch } });
}

export function DataProvider({ children }: { children: React.ReactNode }) {
    const { currentUser, logout, hasPermission } = useUser();
    const { showToast } = useToast();

    // Data State
    const [items, setItems] = useState([]);
    const [locations, setLocations] = useState([]);
    const [attributes, setAttributes] = useState([]);
    const [categories, setCategories] = useState([]);
    const [uoms, setUoms] = useState([]);
    const [sizes, setSizes] = useState([]);
    const [boms, setBoms] = useState([]);
    const [bomsLookup, setBomsLookup] = useState([]);
    const [manufacturingOrders, setManufacturingOrders] = useState<any[]>([]);
    const [productionRuns, setProductionRuns] = useState<any[]>([]);
    const [stockEntries, setStockEntries] = useState([]);
    const [stockBalance, setStockBalance] = useState([]);
    const [workCenters, setWorkCenters] = useState([]);
    const [operations, setOperations] = useState([]);
    const [salesOrders, setSalesOrders] = useState([]);
    const [soStatusCounts, setSoStatusCounts] = useState<Record<string, number>>({});
    const [purchaseOrders, setPurchaseOrders] = useState([]);
    const [poStatusCounts, setPoStatusCounts] = useState<Record<string, number>>({});
    const [samples, setSamples] = useState([]);
    const [samplesMeta, setSamplesMeta] = useState<SamplesMeta>({ total: 0, unread: 0, colorStats: {}, page: 1 });
    const [auditLogs, setAuditLogs] = useState([]);
    const [partners, setPartners] = useState([]);
    const [dashboardKPIs, setDashboardKPIs] = useState<any>({});
    const [dashboardSummary, setDashboardSummary] = useState<any>(null);
    const [dashboardWorkOrders, setDashboardWorkOrders] = useState<any[]>([]);
    const [itemIndex, setItemIndex] = useState<Record<string, ItemIndexEntry>>({});
    const [companyProfile, setCompanyProfile] = useState<any>(null);
    const [printTemplates, setPrintTemplates] = useState<any[]>([]);
    const [wsStatus, setWsStatus] = useState<'connecting' | 'open' | 'closed'>('connecting');

    // UI & Sync State
    // page/total bookkeeping is the same shape for every server-paginated
    // domain — see usePaginatedList.ts. Destructured back into the original
    // per-domain names so every downstream reference below is unchanged.
    const { page: itemPage, setPage: setItemPage, total: itemTotal, setTotal: setItemTotal } = usePageState();
    const { page: woPage, setPage: setWoPage, total: woTotal, setTotal: setWoTotal } = usePageState();
    const { page: prPage, setPage: setPrPage, total: prTotal, setTotal: setPrTotal } = usePageState();
    const { page: auditPage, setPage: setAuditPage, total: auditTotal, setTotal: setAuditTotal } = usePageState();
    const { page: reportPage, setPage: setReportPage, total: reportTotal, setTotal: setReportTotal } = usePageState();
    const { page: soPage, setPage: setSoPage, total: soTotal, setTotal: setSoTotal } = usePageState();
    const { page: poPage, setPage: setPoPage, total: poTotal, setTotal: setPoTotal } = usePageState();
    const [pageSize] = useState(50);
    // Debounced search boxes: same input-echoes/committed-value split, same
    // 350ms delay, same "commit resets to page 1" rule — see usePaginatedList.ts.
    const { input: itemSearchInput, committed: itemSearch, setSearch: handleSetItemSearch } = useDebouncedSearch(setItemPage);
    const [moSearch, setMoSearch] = useState('');
    const [moSoFilter, setMoSoFilter] = useState('');         // '' | 'with' | 'without'
    const [moStatusFilter, setMoStatusFilter] = useState('');
    const [prSearch, setPrSearch] = useState('');
    const { input: soSearchInput, committed: soSearch, setSearch: handleSetSoSearch } = useDebouncedSearch(setSoPage);
    const { input: soCustomerSearchInput, committed: soCustomerSearch, setSearch: handleSetSoCustomerSearch } = useDebouncedSearch(setSoPage);
    const [soStatusFilter, setSoStatusFilter] = useState('ALL');
    const [soSort, setSoSortState] = useState<SortState>(null);
    const { input: poSearchInput, committed: poSearch, setSearch: handleSetPoSearch } = useDebouncedSearch(setPoPage);
    const [poStatusFilter, setPoStatusFilter] = useState('ALL');
    const [prSoFilter, setPrSoFilter] = useState('');           // '' | 'with' | 'without'
    const [prProgressFilter, setPrProgressFilter] = useState(''); // '' | 'complete' | 'incomplete'
    const [categoryL1, setCategoryL1] = useState('');
    const [categoryL2, setCategoryL2] = useState('');
    const [categoryL3, setCategoryL3] = useState('');
    const [auditType, setAuditType] = useState('');
    // A ref, not state: nothing renders from it, and as a fetchData dependency its
    // first-load flip rebuilt fetchData, which re-ran the fetch effect and pulled the
    // landing page's whole data set a second time.
    const isInitialLoadRef = useRef(true);

    // Tracks which domains have received at least one response (success or
    // failure) since page load. Views use this to distinguish "still loading"
    // from "loaded and genuinely empty" — arrays start as [] either way, so
    // without this every list flashes its empty-state text before data arrives.
    const [loadedOnce, setLoadedOnce] = useState<Record<string, boolean>>({});

    // Determinate progress for the FIRST fetchData round only — the one that
    // fans out to master data + items + BOMs + MOs + PRs + samples + partners.
    // `total` is the real number of requests issued (a warm master cache issues
    // fewer), `done` counts responses as they land, so the bar measures
    // something instead of animating a guess. Later fetches are one or two
    // route-scoped requests: a bar there would flicker more than it informs, so
    // they stay on the indeterminate/skeleton loaders.
    const [loadProgress, setLoadProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
    const bootTrackedRef = useRef(false);

    const handleSetMoSearch = useCallback((v: string) => {
        setMoSearch(v); setWoPage(1);
    }, []);

    const handleSetMoSoFilter = useCallback((v: string) => {
        setMoSoFilter(v); setWoPage(1);
    }, []);

    const handleSetMoStatusFilter = useCallback((v: string) => {
        setMoStatusFilter(v); setWoPage(1);
    }, []);

    // Every narrowing of the MO list as one query string, like prFilterQuery below.
    const moFilterQuery = useMemo(() => {
        const p = new URLSearchParams();
        if (moSearch) p.set('search', moSearch);
        if (moSoFilter) p.set('has_sales_order', moSoFilter === 'with' ? 'true' : 'false');
        if (moStatusFilter) p.set('status', moStatusFilter);
        const s = p.toString();
        return s ? `&${s}` : '';
    }, [moSearch, moSoFilter, moStatusFilter]);

    const handleSetPrSearch = useCallback((v: string) => {
        setPrSearch(v); setPrPage(1);
    }, []);

    const handleSetPrSoFilter = useCallback((v: string) => {
        setPrSoFilter(v); setPrPage(1);
    }, []);

    const handleSetPrProgressFilter = useCallback((v: string) => {
        setPrProgressFilter(v); setPrPage(1);
    }, []);

    // Every narrowing applied to the SHARED productionRuns slice, as one query
    // string. Search + the PR-page filters all go through here so the "restore
    // the full list when narrowing clears" guard below only has one key to watch.
    const prFilterQuery = useMemo(() => {
        const p = new URLSearchParams();
        if (prSearch) p.set('search', prSearch);
        if (prSoFilter) p.set('has_sales_order', prSoFilter === 'with' ? 'true' : 'false');
        if (prProgressFilter) p.set('progress', prProgressFilter);
        const s = p.toString();
        return s ? `&${s}` : '';
    }, [prSearch, prSoFilter, prProgressFilter]);

    const handleSetCategoryL1 = useCallback((v: string) => {
        setCategoryL1(v); setCategoryL2(''); setCategoryL3('');
    }, []);

    const handleSetCategoryL2 = useCallback((v: string) => {
        setCategoryL2(v); setCategoryL3('');
    }, []);

    const handleSetSoStatusFilter = useCallback((v: string) => {
        setSoStatusFilter(v); setSoPage(1);
    }, []);

    // Re-sorting reorders the WHOLE filtered set, so the row that was on page 3 is
    // very likely not there any more — stay on page 3 and the user lands somewhere
    // arbitrary in the new order. Same rule the search/status setters follow.
    const handleSetSoSort = useCallback((s: SortState) => {
        setSoSortState(s); setSoPage(1);
    }, []);

    // The /sales-orders window + filter + sort query, built in ONE place so its three
    // callers — the central fetchData, the targeted refreshSalesOrders, and the view's
    // Print Table export — can't drift into asking for different slices of the same
    // list. All three had their own copy of the filter block, and the print one had
    // already drifted: it never sent the sort, so the printout came back in server
    // default order while the screen showed something else.
    // `uncapped` is the print/CSV case: every row matching the active filter, not the
    // visible page (backend reads limit=0 as "no cap").
    const soQuery = useCallback((page: number, opts?: { uncapped?: boolean }) => {
        const p = new URLSearchParams();
        if (soStatusFilter && soStatusFilter !== 'ALL') p.set('status', soStatusFilter);
        if (soSearch) p.set('search', soSearch);
        if (soCustomerSearch) p.set('customer', soCustomerSearch);
        if (soSort) { p.set('sort_by', soSort.key); p.set('sort_dir', soSort.dir === 1 ? 'asc' : 'desc'); }
        if (opts?.uncapped) {
            p.set('limit', '0');
        } else {
            p.set('skip', String((page - 1) * pageSize));
            p.set('limit', String(pageSize));
        }
        return p.toString();
    }, [soStatusFilter, soSearch, soCustomerSearch, soSort, pageSize]);

    const handleSetPoStatusFilter = useCallback((v: string) => {
        setPoStatusFilter(v); setPoPage(1);
    }, []);

    // The /purchase-orders window + filter query, built in ONE place so the
    // central fetchData and the targeted refreshPurchaseOrders can't drift into
    // asking for different pages of the same list. Sends the canonical
    // `page`/`size` (see backend core/pagination.py).
    const poQuery = useCallback((page: number) => {
        const p = new URLSearchParams();
        if (poStatusFilter && poStatusFilter !== 'ALL') p.set('status', poStatusFilter);
        if (poSearch) p.set('search', poSearch);
        p.set('page', String(page));
        p.set('size', String(pageSize));
        return p.toString();
    }, [poStatusFilter, poSearch, pageSize]);

    const authFetch = useCallback(async (url: string, options: any = {}) => {
        const res = await authedFetch(url, options);
        // Still 401 after authedFetch tried the refresh cookie — the session is
        // over, so log out and MainLayout's currentUser-null guard redirects to
        // /login, instead of every caller silently getting back a 401 body it
        // doesn't check for. 403 (valid token, missing permission) is untouched —
        // that's not an auth failure, it shouldn't sign anyone out.
        if (res.status === 401) {
            logout();
        }
        return res;
    }, [logout]);

    // Signature of every page/filter input that changes what fetchData ASKS FOR.
    // The in-flight dedupe below keys on target + this, not on the target alone:
    // one target pulls several domains (the `/sales-orders` batch also re-pulls
    // items, BOMs, MOs and PRs), so its in-flight window is long enough that a
    // second Pager click — or a search committing mid-load — would otherwise be
    // handed back the *running* promise for the previous page and never dispatch.
    // The page number advanced, the rows never changed.
    // JSON rather than a join: search terms are free text, so any separator
    // character could also appear inside a value and collapse two distinct windows.
    const windowKey = JSON.stringify([
        itemPage, woPage, prPage, auditPage, reportPage, soPage, poPage, pageSize,
        itemSearch, moFilterQuery, prFilterQuery, soSearch, soCustomerSearch, soStatusFilter, soSort,
        poSearch, poStatusFilter, categoryL1, categoryL2, categoryL3, auditType,
    ]);

    const inFlightRef = useRef<Record<string, Promise<any>>>({});
    // When each target was last asked for; read by the load-on-arrival effect.
    const askedAtRef = useRef<Record<string, number>>({});
    // Mirror itemIndex into a ref so fetchData can check "do we already have the
    // full item index?" without taking itemIndex as a dependency (which would
    // rebuild the callback on every index update).
    const itemIndexRef = useRef(itemIndex);
    useEffect(() => { itemIndexRef.current = itemIndex; }, [itemIndex]);
    const masterCacheReadRef = useRef<ReturnType<typeof readMasterCache> | null>(null);

    // Monotonic generation guard for the production-runs slice. Requests aren't
    // cancelled, so e.g. a filtered fetch made while /production-runs?pr=X is
    // mounted can resolve AFTER the corrective unfiltered fetch fired on unmount,
    // silently re-narrowing productionRuns for every other page that reads it
    // (MO tab, BOMView) with no further trigger to self-correct. Only the most
    // recently *dispatched* call is allowed to commit.
    const prGenRef = useRef(0);
    // Same latest-request-wins guard for the MO list: a search committed while the
    // page's first, unfiltered load is still running (a ?mo= deep link, a scanned
    // SPK QR) fires a second request, and whichever lands LAST used to win — the
    // slower unfiltered one, so the list showed every MO under the typed code.
    const moGenRef = useRef(0);
    // Same guard for the sales order list: a ?so= link commits its search while the
    // unfiltered first load is still in flight, and that slower response must not win.
    const soGenRef = useRef(0);

    // In-flight counter for the productionRuns slice. `loadedOnce` alone can't gate
    // the PR list's empty state: a SUPERSEDED response (dropped by the generation
    // guard above) still flips loadedOnce, so the list flashes "No Production Runs"
    // until the winning response lands — and the same happens on any refetch that
    // starts after the first load (filter change, page change, targeted refresh).
    // Every dispatched PR fetch holds this above zero until its commit-or-discard
    // is finished, so the skeleton stays up for the whole gap.
    const [prPending, setPrPending] = useState(0);

    const fetchData = useCallback((target?: string) => {
        if (!currentUser) return Promise.resolve();
        // In the new routing system, we can use the pathname or a passed target
        const fetchTarget = target || (typeof window !== 'undefined' ? window.location.pathname.substring(1) : 'dashboard') || 'dashboard';

        askedAtRef.current[fetchTarget] = Date.now();

        // Dedupe: if an identical fetch for this target is already running, reuse it.
        // Collapses the sidebar-click + destination-page-mount double fetch, and the
        // hover-prefetch + click sequence, into a single round-trip to the backend.
        // Keyed on target + windowKey so "identical" means the same *request*, not
        // merely the same target — see the windowKey comment above.
        const inFlightKey = `${fetchTarget} ${windowKey}`;
        if (inFlightRef.current[inFlightKey]) return inFlightRef.current[inFlightKey];

        const run = async () => {
        // Set once the request list is known; drives the app-load bar's cleanup.
        let trackBoot = false;
        let heldPrPending = false;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            // Master data comes from the IndexedDB cache (see masterCache.ts) on the
            // first fetch of a page load, if it is under an hour old.
            const CACHE_TTL = 3600000;
            const firstLoad = isInitialLoadRef.current;
            let masterFetched = false;

            if (firstLoad) {
                // Shared by the fetches a page load starts at once (hover + mount).
                masterCacheReadRef.current ??= readMasterCache();
                const parsed = await masterCacheReadRef.current;
                if (isInitialLoadRef.current && parsed && Date.now() - parsed.timestamp < CACHE_TTL) {
                    const data = parsed.data;
                    setLocations(data.locations || []); setAttributes(data.attributes || []); setCategories(data.categories || []);
                    setUoms(data.uoms || []); setSizes(data.sizes || []); setWorkCenters(data.workCenters || []); setOperations(data.operations || []);
                    setPartners(data.partners || []);
                    // Cached alongside the rest; skipping it here left every print
                    // header without the company name/logo for the cache's hour.
                    setCompanyProfile(data.companyProfile || null);
                    setPrintTemplates(data.printTemplates || []);
                    setItemIndex(data.itemIndex || {});
                    // Synchronously too: the index check below reads the ref, and the
                    // effect that mirrors state into it hasn't run yet — so a cached
                    // index used to be thrown away and re-pulled (4.8 MB at scale).
                    itemIndexRef.current = data.itemIndex || {};
                    isInitialLoadRef.current = false; masterFetched = true;
                    // Master data served from cache issues no requests, so these
                    // domains would otherwise never leave their loading state.
                    setLoadedOnce(prev => ({
                        ...prev, partners: true, locations: true, attributes: true, categories: true,
                        uoms: true, workCenters: true, operations: true,
                    }));
                }
            }

            // A section page (/sections/sales) reads the feeds of the pages under it.
            const section = fetchTarget.startsWith('sections/') ? fetchTarget.slice('sections/'.length) : '';

            const requests: Promise<any>[] = [];
            const requestTypes: string[] = [];
            let myPrGen = 0;
            let myMoGen = 0;
            let mySoGen = 0;

            // 1. MASTER DATA (Locations, Partners, etc.)
            // Fetch if initial load OR explicitly targeted OR on Settings/Locations page
            if ((isInitialLoadRef.current && !masterFetched) || fetchTarget === 'settings' || fetchTarget === 'locations' || fetchTarget === 'item-metadata' || fetchTarget === 'routing') {
                requests.push(authFetch(`${API_BASE}/locations`, { headers })); requestTypes.push('locations');
                requests.push(authFetch(`${API_BASE}/attributes`, { headers })); requestTypes.push('attributes');
                requests.push(authFetch(`${API_BASE}/categories`, { headers })); requestTypes.push('categories');
                requests.push(authFetch(`${API_BASE}/uoms`, { headers })); requestTypes.push('uoms');
                requests.push(authFetch(`${API_BASE}/sizes`, { headers })); requestTypes.push('sizes');
                // Unpaged on purpose: every machine picker walks the whole tree client-side.
                requests.push(authFetch(`${API_BASE}/work-centers`, { headers })); requestTypes.push('work-centers');
                requests.push(authFetch(`${API_BASE}/operations`, { headers })); requestTypes.push('operations');
                // /partners/lookup, not /partners: this feed is the name-resolution
                // index (customer/supplier dropdowns, `.find(p => p.id === x)`, print
                // modals, SectionHome counts), so it must be the WHOLE set. /partners
                // is a page window and silently cut off at its 1000-row default. The
                // paged list view (PartnersView) self-fetches /partners instead.
                requests.push(authFetch(`${API_BASE}/partners/lookup`, { headers })); requestTypes.push('partners');
                requests.push(authFetch(`${API_BASE}/settings/company`, { headers })); requestTypes.push('company-profile');
            }

            // Print templates are refetched on EVERY first load, cache hit included —
            // unlike the rest of the master set. A layout the admin saved on their PC
            // has to reach the floor's next print, and the cached copy can be an hour
            // stale (unbounded, in fact: any later master write re-stamps the cache
            // timestamp while carrying the old templates forward). One small row per
            // customised doc type, so the extra request is cheap.
            if (firstLoad || fetchTarget === 'settings' || fetchTarget === 'print-designer') {
                requests.push(authFetch(`${API_BASE}/print-templates`, { headers })); requestTypes.push('print-templates');
            }

            // 2. DOMAIN DATA (Inventory, Orders, etc.)
            // Only fetch what matches the current route to minimize load
            
            // Items & Inventory
            // NOTE: 'bom' is deliberately NOT in this list. The BOM page renders its
            // line/tree display entirely off itemIndex (/items/lookup, cached), so a
            // plain /bom load no longer pulls the paginated /items page. The array is
            // only needed by the BOMDesigner (create/edit modal) — fetched on demand
            // via fetchTarget 'bom-items' (designer open / deep-link create) or when
            // an item search is active (the designer's server-side picker search).
            const wantItems = ['dashboard', 'inventory', 'sample-masters', 'manufacturing', 'work-orders', 'manufacturing-orders', 'production-runs', 'sales-orders', 'purchase-orders', 'stock', 'reports', 'samples'].some(t => fetchTarget.includes(t))
                || fetchTarget === 'bom-items'
                || (fetchTarget.includes('bom') && !!itemSearch);
            if (wantItems) {
                const skip = (itemPage - 1) * pageSize;
                const effectiveCategoryId = categoryL3 || categoryL2 || categoryL1;
                const categoryParam = effectiveCategoryId ? `&category_id=${effectiveCategoryId}` : '';
                requests.push(authFetch(`${API_BASE}/items?skip=${skip}&limit=${pageSize}&search=${encodeURIComponent(itemSearch)}${categoryParam}`, { headers }));
                requestTypes.push('items');
            }

            // Complete item name/code index — resolves names for items beyond the
            // paginated items page (fixes UUID-instead-of-name in lists/prints,
            // incl. the dashboard WO table). Fetched when we don't have it, or as
            // target 'item-index' after an item is created/edited/deleted — not on
            // every inventory page/search change: it is 4.8 MB at post-migration size.
            const idxEmpty = !itemIndexRef.current || Object.keys(itemIndexRef.current).length === 0;
            if (idxEmpty || fetchTarget === 'item-index') {
                requests.push(authFetch(`${API_BASE}/items/lookup`, { headers })); requestTypes.push('item-lookup');
            }

            // KPIs + dashboard summary (server-side aggregates: warehouse distribution,
            // low-stock names, delivery readiness, recent movements, yield — so the
            // dashboard no longer ships the full stock-balance + all sales-orders).
            if (fetchTarget === 'dashboard' || fetchTarget === '' || section === 'sales' || section === 'inventory') {
                requests.push(authFetch(`${API_BASE}/dashboard/kpis`, { headers }));
                requestTypes.push('kpis');
                requests.push(authFetch(`${API_BASE}/dashboard/summary`, { headers }));
                requestTypes.push('dashboard-summary');
            }

            // Engineering: no BOM feed here. The BOM page pages /boms/summary itself;
            // manufacturing and sales screens ask for the BOMs they show through
            // ensureBoms / ensureBomsLookup (whole-table /boms was 76 MB at scale).

            // MES (Manufacturing Orders + Production Runs)
            // Neither is fetched for 'sales-orders' any more. That page's two PR
            // consumers are both served without the feed now: the PR code chips ride
            // along on each SO row (`production_runs`, see _populate_production_runs)
            // and the duplicate-PR guard asks GET /sales-orders/{id}/pr-coverage for
            // the one order the user clicked. The windowed feed cost 115 kB / 2.7 s on
            // every SO page load — it was the slowest request on the page — and being
            // windowed it was also *wrong* for both: a PR outside the newest 50 lost
            // its chip and read as "not covered", letting the user double-create.
            const isDashboard = fetchTarget === 'dashboard' || fetchTarget === '';
            if (fetchTarget.includes('manufacturing') || fetchTarget.includes('production-runs') || isDashboard || fetchTarget.includes('reports') || section === 'production') {
                const moSkip = (woPage - 1) * pageSize;
                const moSlim = isDashboard ? '&slim=true' : '';
                requests.push(authFetch(`${API_BASE}/manufacturing-orders?skip=${moSkip}&limit=${pageSize}${moSlim}${moFilterQuery}`, { headers }));
                requestTypes.push(isDashboard ? 'manufacturing-orders-slim' : 'manufacturing-orders');
                if (!isDashboard) myMoGen = ++moGenRef.current;
            }
            if (fetchTarget.includes('manufacturing') || fetchTarget.includes('production-runs') || fetchTarget.includes('reports') || section === 'production') {
                const prSkip = (prPage - 1) * pageSize;
                myPrGen = ++prGenRef.current;
                heldPrPending = true;
                setPrPending(n => n + 1);
                requests.push(authFetch(`${API_BASE}/production-runs?skip=${prSkip}&limit=${pageSize}${prFilterQuery}`, { headers }));
                requestTypes.push('production-runs');
            }

            // Stock balances: no plant-wide feed here either — readers ask for their
            // items through ensureStock.

            if (fetchTarget.includes('stock') || fetchTarget.includes('reports')) {
                 const skip = (reportPage - 1) * pageSize;
                 requests.push(authFetch(`${API_BASE}/stock?skip=${skip}&limit=${pageSize}`, { headers }));
                 requestTypes.push('stock-ledger');
            }

            // Sales & CRM
            // Split: sales-orders page reads salesOrders but not samples; samples
            // page reads samples but not salesOrders; customers page reads neither
            // (only partners, fetched separately in master data) — each used to
            // pull both regardless of which one it actually needed.
            if (fetchTarget.includes('sales-orders') || section === 'sales') {
                requests.push(authFetch(`${API_BASE}/sales-orders?${soQuery(soPage)}`, { headers }));
                requestTypes.push('sales-orders');
                mySoGen = ++soGenRef.current;
            }
            // NOT samples: the samples list is server-paginated + server-filtered
            // (tens of thousands of rows), so SampleRequestView drives its own
            // fetches through loadSamples() with the active page/filter query.

            // Procurement
            if (fetchTarget.includes('purchase-orders') || fetchTarget.includes('suppliers') || section === 'procurement') {
                requests.push(authFetch(`${API_BASE}/purchase-orders?${poQuery(poPage)}`, { headers }));
                requestTypes.push('purchase-orders');
            }

            // Partners (Customers/Suppliers) — the unwindowed lookup index, same
            // reason as the master-data fetch above. PartnersView drives its own
            // paged /partners fetch; this refresh keeps the shared dropdowns and
            // name lookups current after a create/edit/delete on those pages.
            if (fetchTarget.includes('customers') || fetchTarget.includes('suppliers') || fetchTarget.includes('samples')) {
                requests.push(authFetch(`${API_BASE}/partners/lookup`, { headers }));
                requestTypes.push('partners');
            }

            // Admin / Audit
            if (fetchTarget.includes('audit-logs') || section === 'administration') {
                const audSkip = (auditPage - 1) * pageSize;
                requests.push(authFetch(`${API_BASE}/audit-logs?skip=${audSkip}&limit=${pageSize}&entity_type=${auditType}`, { headers }));
                requestTypes.push('audit-logs');
            }

            // Each response is applied the moment it lands, not after the whole
            // batch: a page's table used to sit on its skeleton until the slowest
            // sibling request finished (the MO list waited on /production-runs,
            // /boms and /stock/balance it never reads). A view that reads a
            // sibling domain gates on that domain's own `loading` flag instead.
            const total = requests.length;
            if (!bootTrackedRef.current && total > 0) {
                bootTrackedRef.current = true;
                trackBoot = true;
                setLoadProgress({ done: 0, total });
            }
            let done = 0;
            // A flag can cover several requests (the four dashboard payloads share
            // `dashboard`, and the view drops a panel whose payload is absent once
            // the flag reads loaded), so it flips only when the LAST of its
            // requests in this batch settles.
            const outstanding: Record<string, number> = {};
            requestTypes.forEach(t => { const d = LOADING_KEY[t]; if (d) outstanding[d] = (outstanding[d] || 0) + 1; });
            const newMasterData: any = {};
            const failedTypes: string[] = [];
            const apply = async (res: Response, type: string) => {
                if (!res.ok) {
                    console.warn(`[DataContext] ${type} fetch failed: HTTP ${res.status} ${res.url}`);
                    // 403 = this user's role simply isn't granted that domain. Read
                    // endpoints are permission-gated, so a restricted user hits these
                    // by design on any page whose bundle touches a domain they can't
                    // see — surfacing it as a warning toast would nag them on every
                    // load. 401 already logged the user out inside authFetch.
                    // Real failures (500, 404) still report.
                    if (res.status !== 403 && res.status !== 401) failedTypes.push(`${type} (${res.status})`);
                    return;
                }
                const data = await res.json();
                switch(type) {
                    case 'locations': setLocations(data); newMasterData.locations = data; break;
                    case 'attributes': setAttributes(data); newMasterData.attributes = data; break;
                    case 'categories': setCategories(data); newMasterData.categories = data; break;
                    case 'uoms': setUoms(data); newMasterData.uoms = data; break;
                    case 'sizes': setSizes(data); newMasterData.sizes = data; break;
                    case 'work-centers': setWorkCenters(data); newMasterData.workCenters = data; break;
                    case 'operations': setOperations(data); newMasterData.operations = data; break;
                    // /partners/lookup returns a bare array (like /items/lookup), not
                    // the `{items,total,...}` envelope /partners serves.
                    case 'partners': setPartners(data || []); newMasterData.partners = data || []; break;
                    case 'company-profile': setCompanyProfile(data); newMasterData.companyProfile = data; break;
                    case 'print-templates': setPrintTemplates(data || []); newMasterData.printTemplates = data || []; break;
                    case 'items': setItems(data.items); setItemTotal(data.total); break;
                    case 'item-lookup': { const idx: Record<string, ItemIndexEntry> = {}; for (const it of (data || [])) idx[String(it.id)] = { name: it.name, code: it.code, uom: it.uom, lot_tracked: it.lot_tracked, ends: it.ends, variant_type: it.variant_type, attribute_ids: it.attribute_ids, category_id: it.category_id, category_path: it.category_path }; setItemIndex(idx); itemIndexRef.current = idx; newMasterData.itemIndex = idx; break; }
                    case 'kpis': setDashboardKPIs(data); break;
                    case 'dashboard-summary': setDashboardSummary(data); break;
                    case 'manufacturing-orders':
                        if (myMoGen === moGenRef.current) { setManufacturingOrders(data.items); setWoTotal(data.total); }
                        break;
                    case 'manufacturing-orders-slim': setDashboardWorkOrders(data.items); break;
                    case 'production-runs':
                        if (myPrGen === prGenRef.current) { setProductionRuns(data.items); setPrTotal(data.total); }
                        break;
                    case 'stock-ledger': setStockEntries(data.items || []); setReportTotal(data.total || 0); break;
                    case 'sales-orders':
                        if (mySoGen === soGenRef.current) { setSalesOrders(data.items || []); setSoTotal(data.total || 0); setSoStatusCounts(data.status_counts || {}); }
                        break;
                    case 'purchase-orders': setPurchaseOrders(data.items || []); setPoTotal(data.total || 0); setPoStatusCounts(data.status_counts || {}); break;
                    case 'audit-logs': setAuditLogs(data.items); setAuditTotal(data.total); break;
                }
            };
            const results = await Promise.allSettled(requests.map((p, i) => p
                .then(res => apply(res, requestTypes[i]))
                // Flag flips AFTER the data setter, success or HTTP failure alike,
                // so no render ever sees "loaded" over a still-empty list.
                .finally(() => {
                    const d = LOADING_KEY[requestTypes[i]];
                    if (d && --outstanding[d] === 0) setLoadedOnce(prev => (prev[d] ? prev : { ...prev, [d]: true }));
                    if (trackBoot) setLoadProgress({ done: ++done, total });
                })));
            if (failedTypes.length > 0) {
                showToast(`Some data could not be loaded: ${failedTypes.join(', ')}`, 'warning');
            }
            // A request that never got a response (offline, DNS, bad JSON) goes to
            // the catch below, as before — and skips the cache write and the
            // isInitialLoad flip, so the next fetch retries the master set whole.
            const crashed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
            if (crashed) throw crashed.reason;
            if (Object.keys(newMasterData).length > 0) {
                isInitialLoadRef.current = false;
                // Not awaited, and its failure is its own: a full or blocked store
                // must never surface as the "Network error" below.
                updateMasterCache(prev => ({ timestamp: Date.now(), data: { ...(prev?.data || {}), ...newMasterData } }));
            }
        } catch (e) {
            console.error("Fetch Error", e);
            showToast('Network error — could not reach the server. Check your connection.', 'danger');
            // Whole round-trip failed before any response was read (offline, DNS,
            // CORS...) — mark every domain as "attempted" so views fall back to
            // their empty/error state instead of spinning forever.
            setLoadedOnce(prev => ({ ...prev, ...Object.fromEntries(Object.values(LOADING_KEY).map(k => [k, true])) }));
        } finally {
            // Retire the bar on both paths — a failed boot must not leave it
            // parked at a partial fill forever.
            if (trackBoot) setLoadProgress({ done: 0, total: 0 });
            // Released only here, AFTER the response loop has committed
            // setProductionRuns — releasing it at fetch-resolve time would reopen
            // the same empty-state gap while the JSON is still being parsed.
            if (heldPrPending) setPrPending(n => n - 1);
        }
        };

        const p = run().finally(() => { delete inFlightRef.current[inFlightKey]; });
        inFlightRef.current[inFlightKey] = p;
        return p;
    }, [currentUser, windowKey, itemPage, woPage, prPage, auditPage, reportPage, soPage, poPage, itemSearch, moFilterQuery, prFilterQuery, soQuery, poQuery, categoryL1, categoryL2, categoryL3, auditType, pageSize, showToast]);

    // Every targeted refresh below used to swallow its failure with a
    // console.error: the screen kept showing the rows it already had, with
    // nothing to say they were stale. Toast instead — but at most once per
    // domain per 30s, so the dashboard's 60s KPI poll can't turn one outage
    // into a stream of identical toasts.
    const refreshErrorAtRef = useRef<Record<string, number>>({});
    const reportRefreshError = useCallback((domain: string, e: unknown) => {
        console.error(`${domain} refresh failed`, e);
        const now = Date.now();
        if (now - (refreshErrorAtRef.current[domain] || 0) < 30_000) return;
        refreshErrorAtRef.current[domain] = now;
        showToast(`Could not refresh ${domain} — showing the last data loaded.`, 'warning');
    }, [showToast]);

    // Targeted refresh for the Manufacturing Orders page: re-pull ONLY the MO
    // (root-only) + PR lists. Used after WO/MO/PR mutations instead of the broad
    // fetchData(), which also re-fetched items + the full nested /boms + the whole
    // stock-balance table — none of which a WO/MO create changes. Cuts a WO create
    // from ~5 heavy calls down to 2 light ones.
    const refreshManufacturing = useCallback(async () => {
        if (!currentUser) return;
        setPrPending(n => n + 1);
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const moSkip = (woPage - 1) * pageSize;
            const prSkip = (prPage - 1) * pageSize;
            const myPrGen = ++prGenRef.current;
            const myMoGen = ++moGenRef.current;
            const [moRes, prRes] = await Promise.all([
                authFetch(`${API_BASE}/manufacturing-orders?skip=${moSkip}&limit=${pageSize}${moFilterQuery}`, { headers }),
                authFetch(`${API_BASE}/production-runs?skip=${prSkip}&limit=${pageSize}${prFilterQuery}`, { headers }),
            ]);
            if (moRes.ok && myMoGen === moGenRef.current) { const d = await moRes.json(); setManufacturingOrders(d.items); setWoTotal(d.total); }
            if (prRes.ok && myPrGen === prGenRef.current) { const d = await prRes.json(); setProductionRuns(d.items); setPrTotal(d.total); }
        } catch (e) { reportRefreshError('manufacturing orders', e); }
        finally { setPrPending(n => n - 1); }
    }, [currentUser, woPage, prPage, moFilterQuery, prFilterQuery, pageSize, reportRefreshError]);

    // Targeted refresh for the Purchase Orders page after a PO mutation. Goes
    // straight to /purchase-orders instead of the broad fetchData(): fetchData
    // dedupes by target, so a fire-and-forget fetchData() right after a save can
    // attach to a still-in-flight pre-edit GET of the PO list and re-render the
    // list with stale data — the edit only appeared after a full page reload. A
    // direct, awaited, no-store fetch bypasses the dedup and the HTTP cache, so
    // the list always reflects the just-saved change. Window-aware: it must
    // re-request the page the user is actually on, not page 1.
    const refreshPurchaseOrders = useCallback(async () => {
        if (!currentUser) return;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const res = await authFetch(`${API_BASE}/purchase-orders?${poQuery(poPage)}`, { headers, cache: 'no-store' });
            if (res.ok) { const d = await res.json(); setPurchaseOrders(d.items || []); setPoTotal(d.total || 0); setPoStatusCounts(d.status_counts || {}); }
        } catch (e) { reportRefreshError('purchase orders', e); }
    }, [currentUser, poPage, poQuery, reportRefreshError]);

    // Targeted refresh for the Sales Orders page after a SO mutation — same
    // reasoning as refreshPurchaseOrders: goes straight to /sales-orders instead
    // of the broad fetchData() (items + full /boms + MOs + PRs + samples + partners).
    const refreshSalesOrders = useCallback(async () => {
        if (!currentUser) return;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const mySoGen = ++soGenRef.current;
            const res = await authFetch(`${API_BASE}/sales-orders?${soQuery(soPage)}`, { headers, cache: 'no-store' });
            if (res.ok && mySoGen === soGenRef.current) { const d = await res.json(); setSalesOrders(d.items || []); setSoTotal(d.total || 0); setSoStatusCounts(d.status_counts || {}); }
        } catch (e) { reportRefreshError('sales orders', e); }
    }, [currentUser, soPage, soQuery, reportRefreshError]);

    // The samples list is fetched one page at a time with the filters applied
    // server-side — the table can hold tens of thousands of requests, so it is
    // never loaded whole. The last query is remembered so a mutation (status
    // change, read toggle, delete) can replay the exact page the user is on.
    const sampleQueryRef = useRef<SampleQuery>({ page: 1 });
    // Filter/page changes fire in bursts (typing, clicking through pages); only
    // the most recently dispatched response may commit, or a slow early request
    // can overwrite the list with the wrong page.
    const sampleGenRef = useRef(0);

    const loadSamples = useCallback(async (q?: SampleQuery): Promise<boolean> => {
        if (!currentUser) return false;
        const query = q ? { ...q } : sampleQueryRef.current;
        // focus_id is a one-shot deep-link jump — don't replay it on refresh.
        sampleQueryRef.current = { ...query, focusId: undefined };
        const params = new URLSearchParams();
        params.set('limit', String(SAMPLE_PAGE_SIZE));
        params.set('skip', String((Math.max(1, query.page || 1) - 1) * SAMPLE_PAGE_SIZE));
        if (query.search) params.set('search', query.search);
        if (query.status && query.status !== 'ALL') params.set('status', query.status);
        if (query.categoryValueId && query.categoryValueId !== 'ALL') params.set('category_value_id', query.categoryValueId);
        if (query.createdFrom) params.set('created_from', query.createdFrom);
        if (query.createdTo) params.set('created_to', query.createdTo);
        if (query.focusId) params.set('focus_id', query.focusId);
        if (query.unreadOnly) params.set('unread', 'true');
        const myGen = ++sampleGenRef.current;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const res = await authFetch(`${API_BASE}/samples?${params.toString()}`, { headers, cache: 'no-store' });
            if (res.ok && myGen === sampleGenRef.current) {
                const d = await res.json();
                setSamples(d.items || []);
                setSamplesMeta({
                    total: d.total || 0,
                    unread: d.unread || 0,
                    colorStats: d.color_stats || {},
                    page: d.page || 1,
                });
                return true;
            }
        } catch (e) {
            reportRefreshError('samples', e);
        } finally {
            if (myGen === sampleGenRef.current) setLoadedOnce(prev => ({ ...prev, samples: true }));
        }
        return false;
    }, [currentUser, reportRefreshError]);

    /** Re-run the current samples query after a mutation. */
    const refreshSamples = useCallback(() => loadSamples(), [loadSamples]);

    // Targeted refresh for the Item Metadata page (categories/UOMs/attributes
    // CRUD) — that page reads only these 3 collections, but every small mutation
    // called the broad fetchData(), which on this route refetches ALL master data
    // (locations, sizes, work-centers, operations, partners, company) + items +
    // item-lookup as well.
    const refreshItemMetadata = useCallback(async () => {
        if (!currentUser) return;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const [catRes, uomRes, attrRes] = await Promise.all([
                authFetch(`${API_BASE}/categories`, { headers, cache: 'no-store' }),
                authFetch(`${API_BASE}/uoms`, { headers, cache: 'no-store' }),
                authFetch(`${API_BASE}/attributes`, { headers, cache: 'no-store' }),
            ]);
            const patch: Record<string, any> = {};
            if (catRes.ok) { const d = await catRes.json(); setCategories(d); patch.categories = d; }
            if (uomRes.ok) { const d = await uomRes.json(); setUoms(d); patch.uoms = d; }
            if (attrRes.ok) { const d = await attrRes.json(); setAttributes(d); patch.attributes = d; }
            // Write through: without this the next page load restores the pre-edit
            // masters from the cache and the unit you just created is gone again.
            patchMasterCache(patch);
        } catch (e) { reportRefreshError('item metadata', e); }
    }, [currentUser, reportRefreshError]);

    // Targeted refresh for the Routing page (work centers/operations CRUD) —
    // that page reads only workCenters/operations/locations, but every mutation
    // called fetchData('routing'), which refetches ALL 9 master-data endpoints
    // (locations, attributes, categories, uoms, sizes, work-centers, operations,
    // partners, company).
    const refreshRouting = useCallback(async () => {
        if (!currentUser) return;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const [wcRes, opRes, locRes] = await Promise.all([
                authFetch(`${API_BASE}/work-centers`, { headers, cache: 'no-store' }),
                authFetch(`${API_BASE}/operations`, { headers, cache: 'no-store' }),
                authFetch(`${API_BASE}/locations`, { headers, cache: 'no-store' }),
            ]);
            const patch: Record<string, any> = {};
            if (wcRes.ok) { const d = await wcRes.json(); setWorkCenters(d); patch.workCenters = d; }
            if (opRes.ok) { const d = await opRes.json(); setOperations(d); patch.operations = d; }
            if (locRes.ok) { const d = await locRes.json(); setLocations(d); patch.locations = d; }
            patchMasterCache(patch);
        } catch (e) { reportRefreshError('routing', e); }
    }, [currentUser, reportRefreshError]);

    // ── On-demand BOMs and stock ─────────────────────────────────────────────
    // The whole-table feeds (/boms, /boms/lookup, /stock/balance) grew to 76 MB /
    // 11 MB / 1.7 MB and 3–19 s at post-migration volumes, and held an API worker
    // the whole time. Screens now ask for the ids/items they show: each key is
    // fetched once and kept, and a live event re-pulls only the keys held.
    const bomStoresRef = useRef({
        full: { path: '/boms', set: setBoms, rows: new Map<string, any>(), ids: new Set<string>(), itemIds: new Set<string>() },
        slim: { path: '/boms/lookup', set: setBomsLookup, rows: new Map<string, any>(), ids: new Set<string>(), itemIds: new Set<string>() },
    });
    const stockItemsRef = useRef(new Set<string>());
    const lookupsInFlightRef = useRef(new Set<Promise<unknown>>());
    const [bomPending, setBomPending] = useState(0);
    const [stockPending, setStockPending] = useState(0);

    // One GET per chunk of keys per param — 100 UUIDs keep the URL ~3.7 kB, well
    // inside what the Next proxy and uvicorn accept.
    const fetchByKeys = useCallback(async (path: string, params: Record<string, string[]>) => {
        const sep = path.includes('?') ? '&' : '?';
        const urls: string[] = [];
        for (const [name, keys] of Object.entries(params)) {
            for (let i = 0; i < keys.length; i += 100) urls.push(`${API_BASE}${path}${sep}${name}=${keys.slice(i, i + 100).join(',')}`);
        }
        const out: any[] = [];
        for (const res of await Promise.all(urls.map(u => authFetch(u, { cache: 'no-store' })))) {
            if (!res.ok) throw new Error(`HTTP ${res.status} ${res.url}`);
            out.push(...await res.json());
        }
        return out;
    }, [authFetch]);

    const track = useCallback(<T,>(p: Promise<T>) => {
        lookupsInFlightRef.current.add(p);
        p.finally(() => lookupsInFlightRef.current.delete(p)).catch(() => {});
        return p;
    }, []);

    const ensureBomsIn = useCallback(async (kind: 'full' | 'slim', { ids = [], itemIds = [] }: BomKeys) => {
        const store = bomStoresRef.current[kind];
        const wantIds = Array.from(new Set(ids.filter(Boolean).map(String)));
        const wantItems = Array.from(new Set(itemIds.filter(Boolean).map(String)));
        const newIds = wantIds.filter(k => !store.ids.has(k));
        const newItems = wantItems.filter(k => !store.itemIds.has(k));
        if (newIds.length || newItems.length) {
            newIds.forEach(k => store.ids.add(k));
            newItems.forEach(k => store.itemIds.add(k));
            setBomPending(n => n + 1);
            await track((async () => {
                try {
                    const rows = await fetchByKeys(store.path, { ids: newIds, item_ids: newItems });
                    for (const r of rows) store.rows.set(String(r.id), r);
                    store.set(Array.from(store.rows.values()) as any);
                } catch (e) {
                    // Forget the keys so the next ask retries them.
                    newIds.forEach(k => store.ids.delete(k));
                    newItems.forEach(k => store.itemIds.delete(k));
                    reportRefreshError('BOMs', e);
                } finally { setBomPending(n => n - 1); }
            })());
        }
        // Keys someone else is already fetching: wait for those too.
        await Promise.allSettled(Array.from(lookupsInFlightRef.current));
        const items = new Set(wantItems);
        const idSet = new Set(wantIds);
        return Array.from(store.rows.values()).filter((b: any) => idSet.has(String(b.id)) || items.has(String(b.item_id)));
    }, [fetchByKeys, track, reportRefreshError]);
    const ensureBoms = useCallback((keys: BomKeys) => ensureBomsIn('full', keys), [ensureBomsIn]);
    const ensureBomsLookup = useCallback((keys: BomKeys) => ensureBomsIn('slim', keys), [ensureBomsIn]);

    // Re-pull every held key and rebuild the store from the answer, so an edited
    // BOM refreshes and a deleted one drops out.
    const reloadBoms = useCallback(async () => {
        for (const store of Object.values(bomStoresRef.current)) {
            if (!store.ids.size && !store.itemIds.size) continue;
            try {
                const rows = await fetchByKeys(store.path, { ids: [...store.ids], item_ids: [...store.itemIds] });
                store.rows = new Map(rows.map((r: any) => [String(r.id), r]));
                store.set(Array.from(store.rows.values()) as any);
            } catch (e) { reportRefreshError('BOMs', e); }
        }
    }, [fetchByKeys, reportRefreshError]);

    const ensureStock = useCallback(async (itemIds: string[]) => {
        const held = stockItemsRef.current;
        const fresh = Array.from(new Set(itemIds.filter(Boolean).map(String))).filter(k => !held.has(k));
        if (fresh.length) {
            fresh.forEach(k => held.add(k));
            setStockPending(n => n + 1);
            await track((async () => {
                try {
                    const rows = await fetchByKeys('/stock/balance?lean=true', { item_ids: fresh });
                    const got = new Set(fresh);
                    setStockBalance(prev => [...prev.filter((r: any) => !got.has(String(r.item_id))), ...rows] as any);
                } catch (e) {
                    fresh.forEach(k => held.delete(k));
                    reportRefreshError('stock balances', e);
                } finally { setStockPending(n => n - 1); }
            })());
        }
        await Promise.allSettled(Array.from(lookupsInFlightRef.current));
    }, [fetchByKeys, track, reportRefreshError]);

    // Targeted refresh for a STOCK_UPDATE live event — the held items only.
    const refreshStockBalance = useCallback(async () => {
        if (!currentUser || !stockItemsRef.current.size) return;
        try {
            const rows = await fetchByKeys('/stock/balance?lean=true', { item_ids: [...stockItemsRef.current] });
            setStockBalance(rows as any);
        } catch (e) { reportRefreshError('stock balances', e); }
    }, [currentUser, fetchByKeys, reportRefreshError]);

    // Targeted refresh for a PRINT_TEMPLATE_UPDATE live event. Deliberately NOT
    // route-aware (unlike production/stock): a print modal can open from any page,
    // so a layout the client just saved must reach every screen, not only the
    // designer's. Cheap — one row per customised document type.
    const refreshPrintTemplates = useCallback(async () => {
        if (!currentUser) return;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const res = await authFetch(`${API_BASE}/print-templates`, { headers, cache: 'no-store' });
            if (res.ok) {
                const data = await res.json() || [];
                setPrintTemplates(data);
                // Write through: without this the next page load restores the pre-edit
                // templates from the master cache and prints the old layout.
                patchMasterCache({ printTemplates: data });
            }
        } catch (e) { reportRefreshError('print templates', e); }
    }, [currentUser, reportRefreshError]);

    // Targeted refresh for a KPI_UPDATE live event while on the dashboard — only
    // the KPI and summary calls, not the broad fetchData('dashboard') (which also
    // re-pulls paginated items + item-lookup + a slim MO page, none of which a
    // KPI ping (fired by nearly every sales/sample/stock/item mutation) changes).
    const refreshDashboardKPIs = useCallback(async () => {
        if (!currentUser) return;
        try {
            const token = localStorage.getItem('access_token');
            const headers = { 'Authorization': `Bearer ${token}` };
            const [kpiRes, summaryRes] = await Promise.all([
                authFetch(`${API_BASE}/dashboard/kpis`, { headers, cache: 'no-store' }),
                authFetch(`${API_BASE}/dashboard/summary`, { headers, cache: 'no-store' }),
            ]);
            if (kpiRes.ok) setDashboardKPIs(await kpiRes.json());
            if (summaryRes.ok) setDashboardSummary(await summaryRes.json());
        } catch (e) { reportRefreshError('dashboard KPIs', e); }
    }, [currentUser, reportRefreshError]);

    // useCallback, not a bare arrow: it sits in the context value's memo deps, and a
    // fresh function every render made that memo recompute every render — so every
    // useData() consumer re-rendered on unrelated provider state changes.
    const handleTabHover = useCallback((tab: string) => fetchData(tab), [fetchData]);

    // Not on /login: sign-in sets currentUser there, just before the push to the page
    // that has something to load.
    useEffect(() => { if (currentUser && window.location.pathname !== '/login') fetchData(); }, [currentUser, itemPage, woPage, prPage, auditPage, reportPage, soPage, poPage, itemSearch, moFilterQuery, prFilterQuery, soSearch, soCustomerSearch, soStatusFilter, soSort, poSearch, poStatusFilter, categoryL1, categoryL2, categoryL3, auditType, fetchData]);

    // When the manufacturing PR filter is CLEARED (e.g. leaving /production-runs
    // after a deep-link PR-badge click narrowed the shared list to one PR), the
    // global productionRuns must be restored to the full set for every page that
    // reads it (MO tab, BOMView). The corrective fetchData() above can be swallowed
    // by the target dedupe when a narrowed same-target fetch (nav hover-prefetch,
    // sidebar click dispatched while prSearch was still set) is already in flight,
    // leaving the list stuck narrowed until a hard refresh. This dedupe-free,
    // generation-guarded refetch bumps the generation LAST and bypasses the dedupe,
    // so the unfiltered result always wins over any stale narrowed fetch.
    const prevPrFilterRef = useRef(prFilterQuery);
    useEffect(() => {
        const prev = prevPrFilterRef.current;
        prevPrFilterRef.current = prFilterQuery;
        if (!(prev && !prFilterQuery && currentUser)) return;
        (async () => {
            setPrPending(n => n + 1);
            try {
                const token = localStorage.getItem('access_token');
                const headers = { 'Authorization': `Bearer ${token}` };
                const prSkip = (prPage - 1) * pageSize;
                const myPrGen = ++prGenRef.current;
                const res = await authFetch(`${API_BASE}/production-runs?skip=${prSkip}&limit=${pageSize}`, { headers, cache: 'no-store' });
                if (res.ok && myPrGen === prGenRef.current) { const d = await res.json(); setProductionRuns(d.items); setPrTotal(d.total); }
            } catch (e) { reportRefreshError('production runs', e); }
            finally { setPrPending(n => n - 1); }
        })();
    }, [prFilterQuery, currentUser, prPage, pageSize, reportRefreshError]);

    // WebSocket Logic
    const fetchDataRef = useRef(fetchData);
    useEffect(() => { fetchDataRef.current = fetchData; }, [fetchData]);
    const refreshManufacturingRef = useRef(refreshManufacturing);
    useEffect(() => { refreshManufacturingRef.current = refreshManufacturing; }, [refreshManufacturing]);
    const refreshStockBalanceRef = useRef(refreshStockBalance);
    useEffect(() => { refreshStockBalanceRef.current = refreshStockBalance; }, [refreshStockBalance]);
    const reloadBomsRef = useRef(reloadBoms);
    useEffect(() => { reloadBomsRef.current = reloadBoms; }, [reloadBoms]);
    const refreshDashboardKPIsRef = useRef(refreshDashboardKPIs);
    useEffect(() => { refreshDashboardKPIsRef.current = refreshDashboardKPIs; }, [refreshDashboardKPIs]);
    const refreshPrintTemplatesRef = useRef(refreshPrintTemplates);
    useEffect(() => { refreshPrintTemplatesRef.current = refreshPrintTemplates; }, [refreshPrintTemplates]);
    const refreshItemMetadataRef = useRef(refreshItemMetadata);
    useEffect(() => { refreshItemMetadataRef.current = refreshItemMetadata; }, [refreshItemMetadata]);
    const refreshRoutingRef = useRef(refreshRouting);
    useEffect(() => { refreshRoutingRef.current = refreshRouting; }, [refreshRouting]);
    // Held in a ref, not read from the closure: hasPermission is rebuilt on every
    // UserContext render, and putting it in the socket effect's deps would tear
    // down and reopen the WebSocket on unrelated renders.
    const hasPermissionRef = useRef(hasPermission);
    useEffect(() => { hasPermissionRef.current = hasPermission; }, [hasPermission]);
    const logoutRef = useRef(logout);
    useEffect(() => { logoutRef.current = logout; }, [logout]);
    // The live socket, exposed outside its effect so the subscribe frame can be
    // re-sent on navigation without tearing the connection down and back up.
    const wsRef = useRef<WebSocket | null>(null);
    const sentTopicsRef = useRef<string>('');
    // Resume cursor: the highest event seq this tab has seen. Survives reconnects
    // (it lives outside the socket effect), not page loads — a reload refetches
    // everything on mount anyway, so it has nothing to catch up on.
    const lastSeqRef = useRef<number>(0);
    const pathname = usePathname();

    // Load a route's data on arrival, however the user got there: a sidebar click has
    // already asked (handleTabHover), but a link inside a page, the back button and the
    // phone menu have not, and their tables sat on skeletons. The short wait lets a deep
    // link (?so=) commit its search first, so one filtered request goes out, not two.
    useEffect(() => {
        const target = (pathname || '/').slice(1) || 'dashboard';
        if (!currentUser || target === 'login') return;
        const id = setTimeout(() => {
            if (Date.now() - (askedAtRef.current[target] || 0) > 10_000) fetchData(target);
        }, 50);
        return () => clearTimeout(id);
    }, [pathname, currentUser, fetchData]);

    // Pages that own their data (e.g. /work-orders fetches its own list) subscribe
    // here to be told when a debounced batch of live events has arrived.
    //
    // Subscribers declare WHICH kinds they want rather than filtering inside their
    // callback: the declared kinds are what the WebSocket subscribe frame is built
    // from, so the server can stop sending this connection events nothing on the
    // screen reads. A callback that filtered internally looked identical from out
    // here — every subscriber appeared to want everything.
    type LiveSub = { kinds: Set<LiveKind>; fn: (kind: LiveKind) => void };
    const liveSubsRef = useRef<Set<LiveSub>>(new Set());
    // Bumped on subscribe/unsubscribe so the topic effect below recomputes; a ref
    // alone would change without telling React anything.
    const [liveSubsVersion, setLiveSubsVersion] = useState(0);
    const subscribeLiveEvents = useCallback((kinds: LiveKind[], fn: (kind: LiveKind) => void) => {
        const sub: LiveSub = { kinds: new Set(kinds), fn };
        liveSubsRef.current.add(sub);
        setLiveSubsVersion(v => v + 1);
        return () => { liveSubsRef.current.delete(sub); setLiveSubsVersion(v => v + 1); };
    }, []);
    const notifyLiveSubs = useCallback((kind: LiveKind) => {
        liveSubsRef.current.forEach(sub => {
            if (!sub.kinds.has(kind)) return;
            try { sub.fn(kind); } catch {}
        });
    }, []);
    const notifyLiveSubsRef = useRef(notifyLiveSubs);
    useEffect(() => { notifyLiveSubsRef.current = notifyLiveSubs; }, [notifyLiveSubs]);

    // What this screen needs, as a topic set the server filters on: the kinds
    // DataContext refetches for this route, plus every mounted subscriber's own,
    // plus route-independent 'system'.
    const sendSubscribe = useCallback((force = false) => {
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const topics = new Set<string>(['system']);
        routeLiveKinds(pathname || '/').forEach(k => topics.add(k));
        liveSubsRef.current.forEach(sub => sub.kinds.forEach(k => topics.add(k)));
        const payload = Array.from(topics).sort().join(',');
        if (!force && payload === sentTopicsRef.current) return;
        sentTopicsRef.current = payload;
        try { ws.send(JSON.stringify({ type: 'subscribe', topics: Array.from(topics) })); } catch {}
    }, [pathname]);
    const sendSubscribeRef = useRef(sendSubscribe);
    useEffect(() => { sendSubscribeRef.current = sendSubscribe; }, [sendSubscribe]);

    // Re-declare on navigation and whenever a subscriber mounts/unmounts. Missing
    // an event in the gap between arriving on a route and this frame landing is
    // not a staleness risk: every page fetches on mount anyway, which pulls the
    // same data the event would have prompted.
    useEffect(() => { sendSubscribe(); }, [sendSubscribe, liveSubsVersion]);

    useEffect(() => {
        if (!currentUser) return;

        // WebSocket logic is safe here as it only runs on client
        const wsUrl = API_BASE.replace(/^http/, 'ws') + '/ws/events';
        let ws: WebSocket;
        let reconnectTimer: any;
        let pingTimer: any;
        let flushTimer: any = null;
        let lastActivity = Date.now();

        // Debounce buffer: a burst of WS events (bulk status change, PR creation
        // fan-out) collapses into ONE refetch + ONE toast per 800ms window instead
        // of one heavy refetch per message. Each of those refetches used to pull
        // items + the full nested /boms + all-level MOs + PRs — a storm.
        const pending = { kinds: new Set<LiveKind>(), codes: new Map<string, string>(), domains: new Set<string>() };

        const flushLive = () => {
            flushTimer = null;
            const kinds = new Set(pending.kinds);
            const codes = new Map(pending.codes);
            const domains = new Set(pending.domains);
            pending.kinds.clear(); pending.codes.clear(); pending.domains.clear();
            const path = typeof window !== 'undefined' ? window.location.pathname : '';
            const onDashboard = path === '/' || path.startsWith('/dashboard');
            // Route-aware refresh: only re-pull what the CURRENT page reads. Every
            // page re-fetches on mount, so skipping unrelated routes is safe —
            // they're fresh again the moment the user navigates there. Same table
            // the subscribe frame is built from, so the two cannot drift.
            const routeKinds = routeLiveKinds(path);

            if (kinds.has('production')) {
                if (routeKinds.has('production')) {
                    // Root MOs + PRs only; never all_levels → no wrong-MO flash.
                    if (onDashboard) fetchDataRef.current('dashboard');
                    else refreshManufacturingRef.current();
                }
                notifyLiveSubsRef.current('production');
                // The server already withholds MO events from anyone who can see
                // none of the production pages (core/ws_events.py). This narrows
                // the TOAST specifically: that union includes work_order.view, so
                // a picker with WO access would otherwise be told MO codes and
                // statuses for orders they can't open. Refetches above are
                // unaffected — their endpoints do their own gating.
                if (hasPermissionRef.current('manufacturing_order.view')) {
                    if (codes.size === 1) {
                        const [code, status] = Array.from(codes.entries())[0];
                        showToast(`Manufacturing Order ${code} updated: ${status}`, 'info');
                    } else if (codes.size > 1) {
                        showToast(`${codes.size} manufacturing orders updated`, 'info');
                    }
                }
            }
            if (kinds.has('kpi')) {
                // The production branch above already pulls the dashboard whole.
                if (routeKinds.has('kpi') && !kinds.has('production')) refreshDashboardKPIsRef.current();
                notifyLiveSubsRef.current('kpi');
            }
            if (kinds.has('stock')) {
                if (routeKinds.has('stock')) {
                    if (onDashboard) fetchDataRef.current('dashboard');
                    else refreshStockBalanceRef.current();
                }
                notifyLiveSubsRef.current('stock');
            }
            if (kinds.has('weaving')) {
                // No DataContext-owned domain reads weaving; pages that self-fetch
                // (WeavingMonitorView) subscribe and reload themselves.
                notifyLiveSubsRef.current('weaving');
            }
            if (kinds.has('dyeing')) {
                // Same shape as weaving: DyeingMonitorView self-fetches and subscribes.
                // Note the dye grid ALSO subscribes to 'production', because a logged
                // completion is the numerator of its efficiency and broadcasts
                // MANUFACTURING_ORDER_UPDATE, never a dyeing event.
                notifyLiveSubsRef.current('dyeing');
            }
            if (kinds.has('bom')) {
                // A BOM was created/updated/deleted elsewhere. The /bom page owns its
                // own paginated /boms/summary list and reloads via subscription below;
                // the on-demand stores re-pull just the BOMs they hold.
                if (routeKinds.has('bom')) reloadBomsRef.current();
                notifyLiveSubsRef.current('bom');
            }
            if (kinds.has('metadata')) {
                // Master data: no route gate. These rows are the dropdowns and the
                // name lookups on nearly every form, so a screen that shows none of
                // them is rare enough not to be worth a routing table — but the
                // domain IS honoured, so renaming a colour doesn't re-pull looms.
                if (domains.has('attributes') || domains.has('uoms') || domains.has('categories')) refreshItemMetadataRef.current();
                // The index resolves item names on every screen and is served from the
                // cache across page loads, so it follows every item change; the
                // inventory list itself is re-pulled only where it is shown.
                if (domains.has('items')) {
                    fetchDataRef.current('item-index');
                    if (path.startsWith('/inventory')) fetchDataRef.current('inventory');
                }
                if (domains.has('routing') || domains.has('locations')) refreshRoutingRef.current();
                if (domains.has('partners')) fetchDataRef.current('customers');
                notifyLiveSubsRef.current('metadata');
            }
            if (kinds.has('sales')) {
                // SO status is derived from packing/dispatch events that happen on
                // other pages (and other people's devices), so an SO row can change
                // while nobody touched this list.
                if (routeKinds.has('sales')) fetchDataRef.current('sales-orders');
                notifyLiveSubsRef.current('sales');
            }
        };
        const queueLive = (kind: LiveKind, code?: string, status?: string) => {
            pending.kinds.add(kind);
            if (code) pending.codes.set(code, status || '');
            if (!flushTimer) flushTimer = setTimeout(flushLive, 800);
        };

        // Every event published while the socket was down is gone — the server
        // keeps no backlog and replays nothing on reconnect. So a re-established
        // connection has to assume the screen is stale and re-pull. Queueing all
        // kinds reuses flushLive's route-awareness, so this still only fetches
        // what the CURRENT page reads. No codes are queued: a resync is not news
        // about any one order and must never toast.
        const resyncAfterReconnect = () => {
            (['production', 'kpi', 'stock', 'weaving', 'dyeing', 'bom', 'sales', 'metadata'] as LiveKind[])
                .forEach(k => pending.kinds.add(k));
            ['attributes', 'uoms', 'categories', 'items', 'routing', 'locations', 'partners'].forEach(d => pending.domains.add(d));
            if (flushTimer) clearTimeout(flushTimer);
            flushTimer = setTimeout(flushLive, 0);
        };
        // Set on the first successful handshake. A later auth_ok therefore means a
        // RE-connection, which is the only case that needs the resync above.
        let hasAuthedBefore = false;
        // The token the last handshake sent, and whether it was minted to retry a
        // refused handshake — a second refusal then ends the session instead of
        // looping refresh → connect → 1008.
        let sentToken: string | null = null;
        let retriedWithFresh = false;
        let disposed = false;

        const connect = () => {
            setWsStatus('connecting');
            ws = new WebSocket(wsUrl);
            wsRef.current = ws;
            ws.onopen = () => {
                lastActivity = Date.now();
                // Authenticate first. The server accepts the socket but keeps it
                // out of the broadcast pool — and sends it nothing — until this
                // frame lands, then closes it (1008) if the token doesn't check
                // out. wsStatus stays 'connecting' until the auth_ok reply.
                //
                // `since` is the last event seq we saw: the server replays exactly
                // what we missed while disconnected, instead of us blind-refetching
                // the whole route. Absent on a fresh page load, which needs no
                // catch-up — mounting already fetched everything.
                try {
                    ws.send(JSON.stringify({
                        type: 'auth',
                        token: (sentToken = getAccessToken()),
                        ...(lastSeqRef.current > 0 ? { since: lastSeqRef.current } : {}),
                    }));
                } catch {}
                clearInterval(pingTimer);
                // App-level heartbeat: ping every 25s; if no traffic for 60s the
                // link is dead (server gone, proxy dropped it) — force a reconnect.
                pingTimer = setInterval(() => {
                    if (Date.now() - lastActivity > 60000) { try { ws.close(); } catch {} return; }
                    try { ws.send(JSON.stringify({ type: 'ping' })); } catch {}
                }, 25000);
            };
            ws.onmessage = (event) => {
                lastActivity = Date.now();
                try {
                    const data = JSON.parse(event.data);
                    if (data.type === 'pong') return;
                    // High-water mark, never rewound: the relay can re-publish an
                    // event that failed its first send, and that late arrival must
                    // not drag the resume cursor backwards.
                    if (typeof data.seq === 'number' && data.seq > lastSeqRef.current) {
                        lastSeqRef.current = data.seq;
                    }
                    if (data.type === 'auth_ok') {
                        setWsStatus('open');
                        retriedWithFresh = false;
                        // A fresh connection knows nothing about our topics, so this
                        // must be forced past the "already sent that" check — the
                        // string it compares against belongs to the dead socket.
                        sendSubscribeRef.current(true);
                        // No blunt resync here any more: if we sent a cursor, the
                        // server is already replaying the gap, and each replayed
                        // event drives the same targeted refetch it would have live.
                        // A gap too wide to replay arrives as resync_required below.
                        if (hasAuthedBefore && lastSeqRef.current === 0) resyncAfterReconnect();
                        hasAuthedBefore = true;
                        return;
                    }
                    if (data.type === 'resync_required') {
                        // Offline longer than the event log retains, or too far
                        // behind to replay. Fall back to re-pulling the route.
                        resyncAfterReconnect();
                        return;
                    }
                    switch (data.type as LiveEventType) {
                        case 'MANUFACTURING_ORDER_UPDATE':
                            // Immediate patch of status AND progress totals; the refetch is
                            // still debounced behind it. Guarded on the payload actually
                            // carrying something — several MO broadcasts are id-only
                            // (mark-printed), and patching `status: undefined` used to blank
                            // the row's status chip to grey until the refetch landed.
                            //
                            // A consolidated component MO (is_shared_component) isn't in this
                            // list at all — it hangs off MODependency, not child_mos — so its
                            // completions only land via the refetch. That's the same as before.
                            if (data.mo_id && (data.status || data.qty_completed_total != null)) {
                                setManufacturingOrders((prev: any[]) => {
                                    const next = prev.map((mo: any) => patchMoNode(mo, data));
                                    return next.some((mo: any, i: number) => mo !== prev[i]) ? next : prev;
                                });
                            }
                            queueLive('production', data.code, data.status);
                            break;
                        case 'WORK_ORDER_UPDATE':
                            // No optimistic patch here: `data.status` on this event is the WORK
                            // ORDER's status, and writing it onto the MO row was wrong whenever
                            // the payload also carried an mo_id (bulk WO create does). The
                            // debounced refetch below is what moves the MO board.
                            queueLive('production');
                            break;
                        case 'PRODUCTION_RUN_UPDATE':
                            queueLive('production');
                            break;
                        case 'PRINT_TEMPLATE_UPDATE':
                            // Not debounced: fires once when an admin saves a layout, and
                            // the payload is one small row. No toast — a layout change is
                            // not news to an operator mid-shift.
                            refreshPrintTemplatesRef.current();
                            break;
                        case 'KPI_UPDATE':
                            // A mutation invalidated the KPI cache — refresh dashboard
                            // KPIs + summary so the numbers stay live.
                            queueLive('kpi');
                            break;
                        case 'STOCK_UPDATE':
                        // A quarantine disposition doesn't move stock, but it changes
                        // which stock is packable — same 'stock' subscribers care, and
                        // the Quarantine Packing page reloads off this.
                        case 'QUARANTINE_UPDATE':
                            queueLive('stock');
                            break;
                        case 'BOM_UPDATE':
                            queueLive('bom');
                            break;
                        case 'SALES_ORDER_UPDATE':
                            queueLive('sales');
                            break;
                        case 'WEAVING_RUN_UPDATE':
                            queueLive('weaving');
                            break;
                        case 'DYEING_RUN_UPDATE':
                            queueLive('dyeing');
                            break;
                        case 'MASTER_DATA_UPDATE':
                            // Someone else added a unit / attribute value / location /
                            // work center / partner. Carries the domain, nothing else.
                            if (data.domain) pending.domains.add(data.domain);
                            queueLive('metadata');
                            break;
                        default:
                            break;
                    }
                } catch (e) { console.error("WS Error", e); }
            };
            ws.onclose = (e) => {
                setWsStatus('closed');
                clearInterval(pingTimer);
                // The next socket starts with no server-side topic state, so drop
                // the "already sent" marker with the connection that held it.
                if (wsRef.current === ws) wsRef.current = null;
                sentTopicsRef.current = '';
                // 1008 = the server rejected our token; 4001 = it expired while the
                // socket was open (routine with 15-minute access tokens). Both are
                // terminal for THIS token: renew it from the refresh cookie and
                // reconnect. Sign out only when the refresh is refused or a fresh
                // token is refused too, so MainLayout's currentUser-null guard sends
                // the user to /login. (A server-side failure during the handshake
                // closes 1011, not 1008, precisely so it doesn't end a valid session.)
                if (e.code === 1008 || e.code === 4001) {
                    if (retriedWithFresh) { logoutRef.current(); return; }
                    retriedWithFresh = true;
                    refreshAccessToken(sentToken).then(t => {
                        if (disposed) return;
                        if (t) connect(); else logoutRef.current();
                    }).catch(() => {
                        // Couldn't ask (no network, server restarting): try again.
                        retriedWithFresh = false;
                        if (!disposed) reconnectTimer = setTimeout(connect, 5000);
                    });
                    return;
                }
                if (e.code !== 1000) reconnectTimer = setTimeout(connect, 5000);
            };
            ws.onerror = () => ws.close();
        };
        connect();
        return () => { disposed = true; clearInterval(pingTimer); if (ws) ws.close(1000); clearTimeout(reconnectTimer); clearTimeout(flushTimer); };
    }, [currentUser, showToast]);

    // Dashboard auto-refresh: while the user is viewing the dashboard, refresh
    // KPIs + summary every 60s so numbers stay live without a manual reload.
    useEffect(() => {
        if (!currentUser) return;
        const id = setInterval(() => {
            const path = typeof window !== 'undefined' ? window.location.pathname : '';
            if (path === '/' || path.startsWith('/dashboard')) fetchDataRef.current('dashboard');
        }, 60000);
        return () => clearInterval(id);
    }, [currentUser]);

    const loading = useMemo(() => ({
        items: !loadedOnce.items, boms: bomPending > 0, manufacturingOrders: !loadedOnce.manufacturingOrders,
        // Stays true while ANY PR fetch is in flight, not just before the first
        // one lands — a superseded/late response must not uncover the empty state.
        productionRuns: !loadedOnce.productionRuns || prPending > 0, stockBalance: stockPending > 0,
        stockEntries: !loadedOnce.stockEntries, salesOrders: !loadedOnce.salesOrders,
        purchaseOrders: !loadedOnce.purchaseOrders, samples: !loadedOnce.samples, auditLogs: !loadedOnce.auditLogs,
        partners: !loadedOnce.partners, dashboard: !loadedOnce.dashboard,
        dashboardWorkOrders: !loadedOnce.dashboardWorkOrders,
        locations: !loadedOnce.locations, attributes: !loadedOnce.attributes,
        categories: !loadedOnce.categories, uoms: !loadedOnce.uoms,
        workCenters: !loadedOnce.workCenters, operations: !loadedOnce.operations,
    }), [loadedOnce, prPending, bomPending, stockPending]);

    const value = React.useMemo(() => ({
        items, locations, attributes, categories, uoms, sizes, boms, bomsLookup, manufacturingOrders, productionRuns,
        stockEntries, stockBalance, workCenters, operations, salesOrders, soStatusCounts, purchaseOrders, poStatusCounts, samples, samplesMeta, auditLogs,
        partners, dashboardKPIs, dashboardSummary, dashboardWorkOrders, itemIndex, companyProfile,
        printTemplates, refreshPrintTemplates,
        wsStatus,
        loading,
        loadProgress,
        pagination: { itemPage, setItemPage, itemTotal, woPage, setWoPage, woTotal, prPage, setPrPage, prTotal, auditPage, setAuditPage, auditTotal, reportPage, setReportPage, reportTotal, soPage, setSoPage, soTotal, poPage, setPoPage, poTotal, moSearch, setMoSearch: handleSetMoSearch, moSoFilter, setMoSoFilter: handleSetMoSoFilter, moStatusFilter, setMoStatusFilter: handleSetMoStatusFilter, prSearch, setPrSearch: handleSetPrSearch, prSoFilter, setPrSoFilter: handleSetPrSoFilter, prProgressFilter, setPrProgressFilter: handleSetPrProgressFilter, pageSize },
        filters: { itemSearch: itemSearchInput, setItemSearch: handleSetItemSearch, categoryL1, setCategoryL1: handleSetCategoryL1, categoryL2, setCategoryL2: handleSetCategoryL2, categoryL3, setCategoryL3, auditType, setAuditType, soSearch: soSearchInput, setSoSearch: handleSetSoSearch, soCustomerSearch: soCustomerSearchInput, setSoCustomerSearch: handleSetSoCustomerSearch, soStatusFilter, setSoStatusFilter: handleSetSoStatusFilter, soSort, setSoSort: handleSetSoSort, poSearch: poSearchInput, setPoSearch: handleSetPoSearch, poStatusFilter, setPoStatusFilter: handleSetPoStatusFilter },
        soQuery,
        fetchData, refreshManufacturing, refreshPurchaseOrders, refreshSalesOrders, loadSamples, refreshSamples, refreshItemMetadata, refreshRouting, ensureBoms, ensureBomsLookup, ensureStock, handleTabHover, authFetch, subscribeLiveEvents
    }), [
        items, locations, attributes, categories, uoms, sizes, boms, bomsLookup, manufacturingOrders, productionRuns,
        stockEntries, stockBalance, workCenters, operations, salesOrders, soStatusCounts, purchaseOrders, poStatusCounts, samples, samplesMeta, auditLogs,
        partners, dashboardKPIs, dashboardSummary, dashboardWorkOrders, itemIndex, companyProfile,
        printTemplates, refreshPrintTemplates, wsStatus, loading, loadProgress,
        itemPage, itemTotal, woPage, woTotal, prPage, prTotal, auditPage, auditTotal, reportPage, reportTotal, soPage, soTotal, poPage, poTotal, pageSize,
        itemSearchInput, moSearch, moSoFilter, moStatusFilter, prSearch, prSoFilter, prProgressFilter, categoryL1, categoryL2, categoryL3, auditType,
        soSearchInput, soCustomerSearchInput, soStatusFilter, soSort, soQuery, poSearchInput, poStatusFilter, fetchData, refreshManufacturing, refreshPurchaseOrders, refreshSalesOrders, loadSamples, refreshSamples, refreshItemMetadata, refreshRouting, ensureBoms, ensureBomsLookup, ensureStock, handleTabHover, authFetch,
        handleSetCategoryL1, handleSetCategoryL2, handleSetMoSearch, handleSetMoSoFilter, handleSetMoStatusFilter, handleSetPrSearch, handleSetPrSoFilter, handleSetPrProgressFilter, handleSetItemSearch,
        handleSetSoSearch, handleSetSoCustomerSearch, handleSetSoStatusFilter, handleSetSoSort, handleSetPoSearch, handleSetPoStatusFilter, subscribeLiveEvents
    ]);

    return <DataContext.Provider value={value}>{children}</DataContext.Provider>;
}

export const useData = () => {
    const context = useContext(DataContext);
    if (!context) throw new Error('useData must be used within DataProvider');
    return context;
};
