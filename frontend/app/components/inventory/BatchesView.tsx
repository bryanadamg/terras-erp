'use client';

import React, { Fragment, useState, useRef } from 'react';
import { useToast } from '../shared/Toast';
import ModalWrapper from '../shared/ModalWrapper';
import Pager from '../shared/Pager';
import { centerTypeRank } from '../shared/workCenterTree';
import { useTimezone } from '../../context/TimezoneContext';
import { useConfirm } from '../../context/ConfirmContext';
import { usePaginatedFetch } from '../../context/usePaginatedList';
import BagLabelPrintModal from '../manufacturing/BagLabelPrintModal';
import LotLabelPrintModal from '../manufacturing/LotLabelPrintModal';
import PackedUnitLabelPrintModal from '../packing/PackedUnitLabelPrintModal';
import { useData } from '../../context/DataContext';
import { useRememberedTab } from '../../hooks/useRememberedTab';
import { useFloatingMenu, MenuTriggerButton, FloatingMenu, XPActionButton, StatusChip, CODE_FONT, xpFont, TableSkeleton, useTableSkeletonMetrics, CHIP_RADIUS, OriginChip, VariantChip, xpBtn as xpBtnBase, XP_BTN } from '../shared/xpTheme';
import { useSortable, ExpandedRowPanel, rowStateBg } from '@bryanadamg/terras-ui/components/Table';
import { field as xpInputBase, BTN_TONES, toolbar as xpToolbar } from '@bryanadamg/terras-ui/styles';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import { ToolbarButton, SearchField, pageFillStyle, RefreshButton } from '../shared/shellTheme';
import ExportExcelButton, { xlsDateTime } from '../shared/ExportExcelButton';
import { bevel as sharedXpBevel } from '@bryanadamg/terras-ui/styles';
import { FilterChipBar } from '@bryanadamg/terras-ui/components/FilterChipBar';

const LOT_STATUS_FILTERS = [
  { value: 'active', label: 'Active' },
  { value: 'depleted', label: 'Depleted' },
  { value: '', label: 'All' },
];
import TreeSelect, { buildLocationFilterTree, buildLocationPickerTree, expandLocationFilterValue, buildCategoryTree } from '../shared/TreeSelect';
import SearchableSelect from '@bryanadamg/terras-ui/components/Combobox';
import { useItemSearch, itemToOption } from '../shared/useEntitySearch';
import { PrintChip } from '../manufacturing/WorkOrderPanel';
import { lotSizeText, lotComboLabel, lotColorLabel, type LotVariantAttr } from '../shared/LotChips';
import { isRejectGrade } from '../shared/rejectDisplay';
import { useUser } from '../../context/UserContext';
import { basePerAlt, altToBase, formatAlt } from '../shared/altUnit';
import { ExpanderCell, lvZebra, lvThead, lvTh, TableEmpty, EMPTY_DASH, ResizableTable } from '../shared/listViewTheme';
import { SortableTh } from '@bryanadamg/terras-ui/components/Table';
import { Tabs, TabDef } from '../shared/Tabs';
import { rejectGradeLabel } from '../shared/rejectDisplay';
import ColumnsButton from '../shared/ColumnsButton';

const REJECT_TITLE = 'QC reject — lot drops out of good stock; produced qty returns to its MO';
const SPLIT_TITLE = 'Split — peel a portion off into a new lot (prints a label)';
const DISPOSE_TITLE = 'Dispose rejected lot — write off its remaining stock, or reassign it to another item';

// Either reject grade blocks split/re-reject and allows dispose — the grade only
// changes whether pickers still offer the lot (see components/shared/rejectDisplay).

interface Batch {
  id: string;
  batch_number: string;
  vendor_lot: string | null;
  item_id: string;
  item_code: string | null;
  item_name: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  ends: number | null;
  source_wo_id: string | null;
  label_printed_at?: string | null;
  // Produced-lot size (sized greige/dyed lots); snapshot carries the human label.
  bom_size_id?: string | null;
  bom_size_snapshot?: { size_name?: string | null; label?: string | null } | null;
  // Variant identity of the producing MO — combo/colour, resolved by the batches
  // endpoints. Size lives on the lot; these are what separate two same-size lots.
  variant_attributes?: LotVariantAttr[] | null;
  color_code?: string | null;
  color_name?: string | null;
  color_hex?: string | null;
  labdip_variant_code?: string | null;
  remaining: number | null;
  location_id: string | null;
  location_name: string | null;
  location_path: string[] | null;  // root-first [store, zone, bin]
  quality_status?: string;   // GOOD | REJECTED | REJECT_USABLE | DISPOSED
  // Production origin (beam batches)
  wo_code: string | null;
  mo_id: string | null;
  mo_code: string | null;
  production_run_code: string | null;
  sales_order_code: string | null;
  // GR origin
  po_id: string | null;
  po_number: string | null;
  // Set when the lot is a packed carton (PU-); routes Print Label to the carton sticker.
  packing_order_id: string | null;
  // Counted alt-unit figure beside the kg (12 Pcs, 7 Gross) and its unit.
  alt_qty?: number | null;
  alt_unit?: string | null;
}

interface BatchConsumption {
  id: string;
  manufacturing_order_id: string;
  mo_code: string | null;
  input_batch_id: string;
  output_batch_id: string | null;
  output_batch_number: string | null;
  qty_consumed: number;
  created_at: string;
}

interface Item {
  id: string;
  code: string;
  name: string;
  default_putaway_location_id?: string | null;
}

interface ForwardNode {
  batch: Batch;
  consumptions: ForwardEdge[];
}

interface ForwardEdge extends BatchConsumption {
  child: ForwardNode | null;
}

interface RowTraceState {
  traceBack: any | null;
  forward: ForwardNode | null;
  loading: boolean;
}

interface BatchesViewProps {
  items: Item[];
  locations: any[];
  categories: any[];
  workCenters: any[];
  authFetch: (url: string, opts?: RequestInit) => Promise<Response>;
  apiBase: string;
}

export default function BatchesView({ items, locations, categories, workCenters, authFetch, apiBase }: BatchesViewProps) {
  const { showToast } = useToast();
  const { formatDate: tzDate, formatDateTime: tzDateTime } = useTimezone();
  const { confirm } = useConfirm();
  const { companyProfile, attributes = [], sizes = [], uoms = [] } = useData() as any;
  const { hasPermission } = useUser();
  const canCreate = hasPermission('lot.create');
  const canSplit = hasPermission('lot.split');
  const canDelete = hasPermission('lot.delete');      // delete + write-off dispose
  const canQcReject = hasPermission('lot.qc_reject'); // reject + reassign dispose
  const canChangeSize = hasPermission('lot.change_size');
  const canPrintLabel = hasPermission('lot.print_label');

  const PAGE_SIZE = 50;
  const [itemFilter, setItemFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'depleted'>('active');
  const [locationFilter, setLocationFilter] = useState('');  // '' | 'wh:<id>' | 'loc:<id>'
  const [selectedCat, setSelectedCat] = useState('');
  // Lot type: classifies a lot by the process that produced it — a WorkCenter
  // TYPE's center_type (WEAVING, DYEING, BEAMING, ...), resolved server-side
  // through source_wo -> work_center -> TYPE-root (see /batches/paginated's
  // lot_type param). 'GR' (goods-receipt/manual) and 'PACK' (packed carton) are
  // the two buckets with no producing work center. '' = All.

  const locationTree = React.useMemo(() => buildLocationFilterTree(locations || []), [locations]);
  const itemFilterOptions = React.useMemo(() => [
    { value: '', label: 'All Items' },
    ...items.map((i: Item) => ({ value: i.id, label: i.name, subLabel: i.code })),
  ], [items]);

  // ── Category filter — same tree-select + descendant-inclusive expansion as
  // Stock On-Hand (components/stock/StockOnHandView.tsx). Sent to the server as a
  // comma-joined id list; the backend just does `Item.category_id IN (...)`.
  const cats = categories || [];
  const catTreeOptions = React.useMemo(() => buildCategoryTree(cats), [cats]);
  const catMatchIds = React.useMemo(() => {
    if (!selectedCat) return '';
    const childrenOf: Record<string, string[]> = {};
    for (const c of cats) {
      if (!c.parent_id) continue;
      (childrenOf[c.parent_id] ||= []).push(c.id);
    }
    const set = new Set<string>();
    const stack = [selectedCat];
    while (stack.length) {
      const id = stack.pop()!;
      if (set.has(id)) continue;
      set.add(id);
      for (const child of (childrenOf[id] || [])) stack.push(child);
    }
    return Array.from(set).join(',');
  }, [cats, selectedCat]);

  // ── Lot type filter — tabs built from whichever WorkCenter TYPE roots actually
  // exist under Routing & Ops (node_type='TYPE'), so a canonical bucket doesn't
  // show up empty just because that production stage hasn't been set up yet, and
  // its label is always whatever that TYPE row is actually named there — never a
  // second hardcoded copy that could drift from a rename on the Routing page.
  // Icons have no Routing & Ops equivalent (WorkCenter carries no icon field), so
  // those alone stay a small cosmetic lookup keyed by center_type.
  // GR and PACK are fixed: they're lots with no producing work center at all, so
  // there's no Routing & Ops row to read a label from.
  // Same shared Tabs strip + 'ALL' sentinel pattern as InventoryView's category tabs.
  const LOT_TYPE_ICON: Record<string, string> = {
    COVERING: 'bi-bullseye', BEAMING: 'bi-record-circle', KNITTING: 'bi-diagram-3', WEAVING: 'bi-layers',
    DYEING: 'bi-droplet-half', SETTING: 'bi-thermometer-half', FINISHING: 'bi-check2-circle',
    GENERAL: 'bi-gear',
  };
  const lotTypeTabs: TabDef<string>[] = React.useMemo(() => {
    const seen = new Set<string>();
    const centerTypeTabs = (workCenters || [])
      .filter((wc: any) => wc.node_type === 'TYPE' && wc.center_type)
      .filter((wc: any) => (seen.has(wc.center_type) ? false : (seen.add(wc.center_type), true)))
      .sort((a: any, b: any) => centerTypeRank(a.center_type) - centerTypeRank(b.center_type) || (a.name || '').localeCompare(b.name || ''))
      .map((wc: any) => ({ key: wc.center_type as string, label: wc.name, icon: LOT_TYPE_ICON[wc.center_type] || 'bi-gear' }));
    return [
      { key: 'ALL', label: 'All', icon: 'bi-collection' },
      { key: 'GR', label: 'Goods Receipt', icon: 'bi-truck' },
      ...centerTypeTabs,
      { key: 'PACK', label: 'Packing', icon: 'bi-box-seam' },
    ];
  }, [workCenters]);
  const [lotTypeTab, handleLotTypeTabChange] = useRememberedTab<string>('batches', 'ALL', lotTypeTabs.map(t => t.key));
  const lotTypeFilter = lotTypeTab === 'ALL' ? '' : lotTypeTab;

  // Expand the picked warehouse/zone/bin into its full descendant leaf set so a lot
  // recorded at any depth below it still matches. Sent as one comma-joined value —
  // the shared list hook serializes each filter as a single query param, and
  // /batches/paginated accepts both that and the repeated-param form.
  const locationIds = React.useMemo(
    () => (locationFilter ? expandLocationFilterValue(locations || [], locationFilter).join(',') : ''),
    [locations, locationFilter],
  );

  // Page window, debounced search box, fetch, loading flag and the stale-response
  // race guard all come from the shared hook (context/usePaginatedList.ts).
  const {
    rows: batches, total, loading, page, setPage,
    searchInput, setSearch, refetch: fetchBatches, fetchAll,
  } = usePaginatedFetch<Batch>({
    endpoint: `${apiBase}/batches/paginated`,
    authFetch,
    pageSize: PAGE_SIZE,
    params: {
      item_id: itemFilter,
      status: statusFilter,
      location_id: locationIds,
      category_id: catMatchIds,
      lot_type: lotTypeFilter,
    },
    onError: () => showToast('Failed to load lots', 'danger'),
  });

  // Create form
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [createItemId, setCreateItemId] = useState('');
  const [createNotes, setCreateNotes] = useState('');
  const [createVendorLot, setCreateVendorLot] = useState('');
  const [createQty, setCreateQty] = useState('');
  const [createLocId, setCreateLocId] = useState('');
  const [createEnds, setCreateEnds] = useState('');
  const [createSizeId, setCreateSizeId] = useState('');
  const [createAttrIds, setCreateAttrIds] = useState<string[]>([]);
  const [createColorId, setCreateColorId] = useState('');
  const [createColorOpts, setCreateColorOpts] = useState<any[]>([]);
  const [createAltQty, setCreateAltQty] = useState('');
  const [createAltUom, setCreateAltUom] = useState('');
  const [createAltFactor, setCreateAltFactor] = useState('');
  // Server typeahead: `items` is only DataContext's current page, so an item off
  // that page is unreachable by typing in a client-filtered list.
  const { results: createItemResults, onSearch: onSearchCreateItem, resolve: resolveCreateItem } =
    useItemSearch({ seed: items, enabled: isCreateOpen });
  const createItemOptions = React.useMemo(
    () => (createItemResults || []).map(itemToOption),
    [createItemResults],
  );
  const [creating, setCreating] = useState(false);
  // Variant pickers: the item's own bound attributes plus Combo / Colors, which a
  // greige or yarn item rarely binds but a hand-entered lot still needs. Color
  // Code is the Color Library (30k rows) — searched server-side, not a select.
  const createItem = createItemId ? resolveCreateItem(createItemId) : null;
  // Alt count (12 Pcs) beside the kg. Both typed = two facts, stored as is; only
  // the alt typed = kg derived through the UOM factor and the item's g/y.
  const createAltFactors = (uoms.find((u: any) => u.name === createAltUom)?.factors || []) as any[];
  const createAltQtyNum = parseFloat(createAltQty) || 0;
  const createAltPer = (() => {
    const f = createAltFactors.find((x: any) => String(parseFloat(x.value)) === createAltFactor);
    if (!f) return null;
    return basePerAlt({
      factor: parseFloat(f.value), lengthUom: f.to_uom_name, itemUom: createItem?.uom,
      weightPerUnit: createItem?.weight_per_unit, weightUnit: createItem?.weight_unit,
    });
  })();
  const createDerivedQty = createAltQtyNum > 0 && createAltPer ? altToBase(createAltQtyNum, createAltPer) : null;
  const createEffQty = createQty !== '' ? parseFloat(createQty) : (createDerivedQty ?? NaN);
  const createAttrs = React.useMemo(() => {
    const bound = new Set((createItem?.attribute_ids || []).map(String));
    return attributes.filter((a: any) =>
      a.system_role !== 'labdip_color'
      && (bound.has(String(a.id)) || a.system_role === 'combo' || a.system_role === 'color'));
  }, [createItem, attributes]);
  const setCreateAttrValue = (valId: string, attr: any) => {
    const others = createAttrIds.filter(vid => !attr.values.some((v: any) => v.id === vid));
    setCreateAttrIds(valId ? [...others, valId] : others);
  };
  const searchCreateColor = async (q: string) => {
    try {
      const res = await authFetch(`${apiBase}/colors?search=${encodeURIComponent(q.trim())}&size=20`);
      if (res.ok) {
        const data = await res.json();
        const rows = Array.isArray(data) ? data : (data.items || []);
        // Keep the picked shade in the list so the combobox can still label it.
        setCreateColorOpts(prev => [...prev.filter(c => String(c.id) === createColorId), ...rows.filter((c: any) => String(c.id) !== createColorId)]);
      }
    } catch { /* transient */ }
  };

  // Expandable row trace state
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [rowTraceData, setRowTraceData] = useState<Record<string, RowTraceState>>({});

  // QC reject
  const [rejectBatch, setRejectBatch] = useState<Batch | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectQty, setRejectQty] = useState('');
  const [rejectLocId, setRejectLocId] = useState('');
  // Reject grade: false = REJECTED (scrap-bound, out of every picker), true =
  // REJECT_USABLE (quarantined and out of availability, still pickable).
  const [rejectUsable, setRejectUsable] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  // Rejected stock is quarantined, so the picker is a leaf-selectable location tree.
  const locationPickerTree = React.useMemo(() => buildLocationPickerTree(locations || []), [locations]);
  // A plant normally keeps one defect/quarantine store — preselect it by name so the
  // common case is one click, while any location stays selectable.
  const defaultDefectLocId = React.useMemo(() => {
    const hit = (locations || []).find((l: any) => /defect|reject|quarantine|scrap|karantina|cacat/i.test(`${l.name || ''} ${l.code || ''}`));
    return hit ? String(hit.id) : '';
  }, [locations]);

  const openReject = (b: Batch) => {
    setRejectBatch(b);
    setRejectReason('');
    setRejectQty(b.remaining != null ? String(Number(b.remaining)) : '');
    setRejectLocId(defaultDefectLocId);
  };

  // Split — peel a portion of a lot into a new GOOD sub-lot, then offer to print
  // its label. Same /batches/{id}/split the dyeing stager uses for leftovers.
  const [splitBatch, setSplitBatch] = useState<Batch | null>(null);
  const [splitQty, setSplitQty] = useState('');
  const [splitAlt, setSplitAlt] = useState('');
  const [splitReason, setSplitReason] = useState('');
  const [splitting, setSplitting] = useState(false);
  const [lotLabels, setLotLabels] = useState<any[] | null>(null);

  const openSplit = (b: Batch) => {
    setSplitBatch(b);
    setSplitQty('');
    setSplitAlt('');
    setSplitReason('');
  };

  // Typing the alt count pre-fills the kg in proportion to the lot's own count —
  // a starting figure only; the operator overwrites it with the scale reading.
  const onSplitAltChange = (v: string) => {
    setSplitAlt(v);
    const a = parseFloat(v);
    const parentAlt = Number(splitBatch?.alt_qty ?? 0);
    const rem = Number(splitBatch?.remaining ?? 0);
    if (a > 0 && parentAlt > 0 && rem > 0) setSplitQty(String(Math.round((rem * a / parentAlt) * 100) / 100));
  };

  // Change size — re-label a lot's size in place (same item, same stock), e.g. a
  // dyed lot that came out of its size range.
  const [sizeBatch, setSizeBatch] = useState<Batch | null>(null);
  const [sizeId, setSizeId] = useState('');
  const [sizeReason, setSizeReason] = useState('');
  const [sizeSaving, setSizeSaving] = useState(false);

  const openSizeChange = (b: Batch) => {
    const cur = b.bom_size_snapshot?.size_name;
    setSizeBatch(b);
    setSizeId(String((sizes || []).find((s: any) => s.name === cur)?.id || ''));
    setSizeReason('');
  };

  const handleSizeChange = async () => {
    if (!sizeBatch) return;
    setSizeSaving(true);
    try {
      const res = await authFetch(`${apiBase}/batches/${sizeBatch.id}/size`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ size_id: sizeId || null, reason: sizeReason.trim() || null }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to change size');
      }
      showToast(`Lot ${sizeBatch.batch_number} size updated`, 'success');
      setSizeBatch(null);
      fetchBatches();
    } catch (e: any) {
      showToast(e.message, 'danger');
    } finally {
      setSizeSaving(false);
    }
  };

  // Disposition panel for a rejected lot: write off, or recycle into another item.
  const [disposeBatch, setDisposeBatch] = useState<Batch | null>(null);
  const [disposeMode, setDisposeMode] = useState<'writeoff' | 'reassign'>('writeoff');
  const [disposeReason, setDisposeReason] = useState('');
  const [reassignItemId, setReassignItemId] = useState('');
  const [reassignQty, setReassignQty] = useState('');
  const [reassignLocId, setReassignLocId] = useState('');
  const [disposing, setDisposing] = useState(false);
  // Same server typeahead as the create form — `items` is one page of /items, so
  // the item this lot is being recycled into may not be in it.
  const { results: reassignItemResults, onSearch: onSearchReassignItem, resolve: resolveReassignItem } =
    useItemSearch({ seed: items, enabled: !!disposeBatch });
  const reassignItemOptions = React.useMemo(
    () => (reassignItemResults || []).filter((i: any) => String(i.id) !== String(disposeBatch?.item_id || '')).map(itemToOption),
    [reassignItemResults, disposeBatch],
  );

  const openDispose = (b: Batch) => {
    setDisposeBatch(b);
    setDisposeMode(canDelete ? 'writeoff' : 'reassign');
    setDisposeReason('');
    setReassignItemId('');
    setReassignQty(b.remaining != null ? String(Number(b.remaining)) : '');
    // Default: leave the goods where they are (the defect store). Picking the
    // target item overrides this with its default putaway bin.
    setReassignLocId('');
  };

  const onReassignItemChange = (id: string) => {
    setReassignItemId(id);
    const it: any = resolveReassignItem(id);
    setReassignLocId(it?.default_putaway_location_id ? String(it.default_putaway_location_id) : '');
  };

  const handleSplit = async () => {
    if (!splitBatch) return;
    const rem = Number(splitBatch.remaining ?? 0);
    const q = parseFloat(splitQty);
    if (isNaN(q) || q <= 0) { showToast('Split qty must be positive', 'warning'); return; }
    if (q >= rem - 1e-9) { showToast(`Split qty must be less than remaining (${rem.toFixed(2)})`, 'warning'); return; }
    const alt = parseFloat(splitAlt);
    const hasAlt = splitBatch.alt_qty != null && alt > 0;
    if (hasAlt && alt >= Number(splitBatch.alt_qty) - 1e-9) {
      showToast(`Count must be less than the lot's ${Number(splitBatch.alt_qty)} ${splitBatch.alt_unit || ''}`, 'warning'); return;
    }
    setSplitting(true);
    try {
      const res = await authFetch(`${apiBase}/batches/${splitBatch.id}/split`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ qty: q, alt_qty: hasAlt ? alt : null, reason: splitReason.trim() || null }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Split failed');
      }
      const sub = await res.json();
      showToast(`Split ${q.toFixed(2)} off → ${sub.batch_number}`, 'success');
      setSplitBatch(null);
      fetchBatches();
      setLotLabels([sub]);   // auto-open the print preview for the new leftover lot
    } catch (e: any) {
      showToast(e.message, 'danger');
    } finally {
      setSplitting(false);
    }
  };

  // Output-label reprint. GRG (greige) bags and BM- (warp beam) lots are both born
  // as MOCompletions; fetch the origin MO, find the completion that produced this
  // lot, and hand it to the same BagLabelPrintModal the WO page uses, which picks
  // the bag or beam card off the lot prefix — full-fidelity label, no new payload.
  const [labelData, setLabelData] = useState<{ bags: any[]; wo: any; mo: any; seqStart: number } | null>(null);
  const [cartonLabel, setCartonLabel] = useState<{ order: any; units: any[] } | null>(null);
  const { openId, pos, toggle, close } = useFloatingMenu(160);

  const openBatchLabel = async (b: Batch) => {
    // A packed carton is a Batch row too, but its sticker is the customer-facing
    // one (PO ref, content count, gross/net) built off its packing order — fetch
    // that and print the same card the Packing page does.
    if (b.packing_order_id) {
      const res = await authFetch(`${apiBase}/packing/${b.packing_order_id}`);
      const po = res.ok ? await res.json() : null;
      const unit = (po?.packed_units || []).find((u: any) => String(u.id) === String(b.id));
      if (unit) { setCartonLabel({ order: po, units: [unit] }); return; }
    }
    // Try for the rich weaving bag label (Warna/Lebar/Rak/bag#), which needs the
    // originating MOCompletion. Split leftovers (GRG-…-S1) and manual lots have no
    // completion of their own — fall back to the generic lot label off the Batch.
    if (b.mo_id) {
      const res = await authFetch(`${apiBase}/manufacturing-orders/${b.mo_id}`);
      if (res.ok) {
        const mo = await res.json();
        const comps = (mo.completions || []).filter((c: any) => !c.rejected && c.output_batch_number);
        const comp = comps.find((c: any) => String(c.output_batch_id || '') === String(b.id))
          || comps.find((c: any) => c.output_batch_number === b.batch_number);
        if (comp) {
          const wo = (mo.work_orders || []).find((w: any) => String(w.id) === String(comp.work_order_id || b.source_wo_id || '')) || null;
          // Bag sequence = this completion's order among its WO's non-rejected lotted bags.
          const woBags = comps
            .filter((c: any) => String(c.work_order_id || '') === String(comp.work_order_id || ''))
            .sort((a: any, c: any) => new Date(a.created_at).getTime() - new Date(c.created_at).getTime());
          const seqStart = Math.max(1, woBags.findIndex((c: any) => String(c.id) === String(comp.id)) + 1);
          setLabelData({ bags: [comp], wo, mo, seqStart });
          return;
        }
      }
    }
    // Fallback: plain lot sticker straight off the Batch (split leftovers etc.).
    setLotLabels([b]);
  };

  // Picking the item preselects its default putaway bin, same priority the
  // production putaway suggestion starts from.
  const onCreateItemChange = (id: string) => {
    setCreateItemId(id);
    const it = resolveCreateItem(id);
    setCreateLocId(it?.default_putaway_location_id ? String(it.default_putaway_location_id) : '');
    setCreateEnds(it?.ends != null ? String(it.ends) : '');
    setCreateAttrIds([]);
  };

  const handleCreate = async () => {
    if (!createItemId) { showToast('Select an item', 'warning'); return; }
    const qty = createEffQty;
    if (createQty !== '' && (isNaN(qty) || qty < 0)) { showToast('Quantity must be a positive number', 'warning'); return; }
    if (createAltQty !== '' && !(createAltQtyNum > 0)) { showToast('Alt qty must be a positive number', 'warning'); return; }
    if (createAltQtyNum > 0 && !createAltUom) { showToast('Select the alt unit', 'warning'); return; }
    if (createAltQtyNum > 0 && createQty === '' && createDerivedQty === null) {
      showToast(createAltFactor ? 'Set g/y on the item, or enter the weight' : 'Select the alt factor, or enter the weight', 'warning');
      return;
    }
    const hasQty = !isNaN(qty) && qty > 0;
    if (hasQty && !createLocId) { showToast('Select a location for the opening quantity', 'warning'); return; }
    if (!hasQty && (createAttrIds.length || createColorId)) { showToast('Attributes and color code need an opening quantity', 'warning'); return; }
    const ends = createEnds === '' ? null : parseInt(createEnds, 10);
    if (ends !== null && (isNaN(ends) || ends < 0)) { showToast('Ends must be a whole number', 'warning'); return; }
    setCreating(true);
    try {
      const res = await authFetch(`${apiBase}/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item_id: createItemId,
          notes: createNotes || null,
          vendor_lot: createVendorLot.trim() || null,
          qty: hasQty ? qty : null,
          location_id: hasQty ? createLocId : null,
          ends,
          size_id: createSizeId || null,
          attribute_value_ids: hasQty ? createAttrIds : [],
          color_id: hasQty && createColorId ? createColorId : null,
          alt_qty: createAltQtyNum > 0 ? createAltQtyNum : null,
          alt_uom: createAltQtyNum > 0 ? createAltUom : null,
        }),
      });
      if (res.ok) {
        showToast('Lot created', 'success');
        setIsCreateOpen(false);
        setCreateItemId('');
        setCreateNotes('');
        setCreateVendorLot('');
        setCreateQty('');
        setCreateLocId('');
        setCreateEnds('');
        setCreateSizeId('');
        setCreateAttrIds([]);
        setCreateColorId('');
        setCreateAltQty('');
        setCreateAltUom('');
        setCreateAltFactor('');
        fetchBatches();
      } else {
        const err = await res.json();
        showToast(err.detail || 'Failed to create lot', 'danger');
      }
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (batch: Batch) => {
    const ok = await confirm({
      title: 'Delete Lot',
      message: `Delete lot ${batch.batch_number}? Stock linked to this lot will lose its lot reference.`,
      confirmText: 'Delete',
      variant: 'danger',
    });
    if (!ok) return;
    const res = await authFetch(`${apiBase}/batches/${batch.id}`, { method: 'DELETE' });
    if (res.ok) { showToast('Deleted', 'success'); fetchBatches(); }
    else showToast('Delete failed', 'danger');
  };

  // QC disposition: lot flagged REJECTED (drops out of good stock/pickers);
  // if it was born from a production log, that qty returns to the MO's progress.
  const handleReject = async () => {
    if (!rejectBatch) return;
    const remaining = Number(rejectBatch.remaining ?? 0);
    const q = parseFloat(rejectQty);
    if (rejectQty !== '' && (isNaN(q) || q <= 0)) { showToast('Reject qty must be positive', 'warning'); return; }
    if (!isNaN(q) && q > remaining + 1e-9) { showToast(`Reject qty exceeds remaining (${remaining})`, 'warning'); return; }
    // Omit qty (full reject) when the field is blank or covers the whole balance.
    const partial = rejectQty !== '' && !isNaN(q) && q < remaining - 1e-9;
    setRejecting(true);
    try {
      const res = await authFetch(`${apiBase}/batches/${rejectBatch.id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reason: rejectReason.trim() || null,
          qty: partial ? q : null,
          // Defect store: the rejected stock is transferred there so it never sits
          // on the good-stock shelf. Blank = the server routes it (producing work
          // centre's reject location, then the item master default).
          location_id: rejectLocId || null,
          // Downgrade rather than scrap — the lot stays pickable for consumption
          // (a rejected warp beam still weaves certain items).
          usable: rejectUsable,
        }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to reject lot');
      }
      const destName = rejectLocId
        ? ((locations || []).find((l: any) => String(l.id) === rejectLocId)?.name || '')
        : '';
      showToast(
        `Lot ${rejectBatch.batch_number} rejected${rejectUsable ? ' (usable)' : ''}${destName ? ` — moved to ${destName}` : ''}`,
        'success',
      );
      setRejectBatch(null);
      setRejectReason('');
      setRejectLocId('');
      setRejectUsable(false);
      fetchBatches();
    } catch (err: any) {
      showToast(err.message, 'danger');
    } finally {
      setRejecting(false);
    }
  };

  // Disposition of a rejected lot — two exits, one panel. Write-off physically
  // scraps the remaining stock (deducts from on-hand, like a consumed beam);
  // reassign recycles it into a different item instead, because reject is not
  // always scrap (a beam rejected for one cloth still warps a coarser one).
  const handleDispose = async () => {
    if (!disposeBatch) return;
    const batch = disposeBatch;
    setDisposing(true);
    try {
      if (disposeMode === 'reassign') {
        const rem = Number(batch.remaining ?? 0);
        const q = parseFloat(reassignQty);
        if (!reassignItemId) { showToast('Pick the item to reassign this lot to', 'warning'); return; }
        if (isNaN(q) || q <= 0) { showToast('Reassign qty must be positive', 'warning'); return; }
        if (q > rem + 1e-9) { showToast(`Reassign qty exceeds remaining (${rem.toFixed(2)})`, 'warning'); return; }
        const res = await authFetch(`${apiBase}/batches/${batch.id}/reassign`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            item_id: reassignItemId,
            // Omit qty when it covers the whole balance — the server then moves
            // exactly what's on hand rather than a client-rounded number.
            qty: q < rem - 1e-9 ? q : null,
            location_id: reassignLocId || null,
            reason: disposeReason.trim() || null,
          }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.detail || 'Failed to reassign lot');
        }
        const newLot = await res.json();
        showToast(`Reassigned ${q.toFixed(2)} → ${newLot.batch_number} (${newLot.item_code || ''})`, 'success');
        setDisposeBatch(null);
        fetchBatches();
        setLotLabels([newLot]);   // the recycled goods need a new label on the rack
        return;
      }
      // Writing a lot off zeroes its stock for good — a second step, as a delete gets.
      if (!(await confirm({
        title: `Dispose ${batch.batch_number}`,
        message: `Write off ${Number(batch.remaining ?? 0).toFixed(2)} of ${batch.batch_number}? Its stock is zeroed and this cannot be undone.`,
        confirmText: 'Dispose', variant: 'danger',
      }))) return;
      const res = await authFetch(`${apiBase}/batches/${batch.id}/dispose`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: disposeReason.trim() || null }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to dispose lot');
      }
      showToast(`Lot ${batch.batch_number} disposed`, 'success');
      setDisposeBatch(null);
      fetchBatches();
    } catch (err: any) {
      showToast(err.message, 'danger');
    } finally {
      setDisposing(false);
    }
  };

  // The forward endpoint only returns one hop (this batch -> what consumed it).
  // To show the full downstream pipeline (Beam -> Greige -> Dyed Lot -> ...) we
  // chase each resulting output batch's own /trace recursively, client-side —
  // mirrors what trace-back already does server-side for the backward direction.
  const fetchForwardTree = async (batchId: string, depth = 0, visited: Set<string> = new Set()): Promise<ForwardNode | null> => {
    if (depth >= 6 || visited.has(batchId)) return null;
    visited.add(batchId);
    const res = await authFetch(`${apiBase}/batches/${batchId}/trace`);
    if (!res.ok) return null;
    const data = await res.json();
    const consumptions: BatchConsumption[] = data.consumptions || [];
    const edges: ForwardEdge[] = await Promise.all(consumptions.map(async c => ({
      ...c,
      child: c.output_batch_id ? await fetchForwardTree(c.output_batch_id, depth + 1, visited) : null,
    })));
    return { batch: data.batch, consumptions: edges };
  };

  const toggleExpand = async (b: Batch) => {
    const wasOpen = !!expandedRows[b.id];
    setExpandedRows(prev => ({ ...prev, [b.id]: !wasOpen }));
    if (!wasOpen && !rowTraceData[b.id]) {
      setRowTraceData(prev => ({ ...prev, [b.id]: { traceBack: null, forward: null, loading: true } }));
      const [traceBackRes, forward] = await Promise.all([
        authFetch(`${apiBase}/batches/${b.id}/trace-back`),
        fetchForwardTree(b.id),
      ]);
      const traceBack = traceBackRes.ok ? await traceBackRes.json() : null;
      setRowTraceData(prev => ({ ...prev, [b.id]: { traceBack, forward, loading: false } }));
    }
  };

  const itemMap = Object.fromEntries(items.map(i => [i.id, i]));

  const isDepleted = (b: Batch) => (b.remaining ?? 0) <= 0;

  const batchItemCode = (b: Batch) => b.item_code || itemMap[b.item_id]?.code || '—';

  // Client-side sort of the current page (list is server-paginated). Mirrors the
  // WO table: click a header to toggle asc → desc → off shows the arrow.
  const sortCols = React.useMemo(() => ({
    lot:       (b: Batch) => b.batch_number,
    product:   (b: Batch) => batchItemCode(b),
    itemName:  (b: Batch) => b.item_name || itemMap[b.item_id]?.name || null,
    origin:    (b: Batch) => b.sales_order_code || b.po_number || null,
    wo:        (b: Batch) => b.wo_code || null,
    mo:        (b: Batch) => b.mo_code || null,
    pr:        (b: Batch) => b.production_run_code || null,
    location:  (b: Batch) => (b.location_path && b.location_path.join(' / ')) || b.location_name || null,
    remaining: (b: Batch) => b.remaining ?? null,
    ends:      (b: Batch) => b.ends ?? null,
    notes:     (b: Batch) => b.notes || null,
    created:   (b: Batch) => b.created_at || null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [itemMap]);
  const { sorted: sortedBatches, sort, toggle: toggleSort } = useSortable(batches, sortCols, null);

  // Skeleton sizing: measure one real row so the placeholders shown on the next
  // load are exactly as tall as the rows that replace them.
  const listBodyRef = useRef<HTMLTableSectionElement>(null);
  const skel = useTableSkeletonMetrics('lots-classic', listBodyRef, sortedBatches.length > 0);

  // Small pill/chip — the shared shape for Origin (SO/PO), MO/PR, and Location
  // badges. Square in classic (XP), rounded in modern. Kept on a single line so
  // every table row holds a consistent height.
  const chip = (
    label: React.ReactNode,
    fg: string, bg: string, border: string,
    opts: { mono?: boolean; title?: string } = {},
  ) => (
    <span
      title={opts.title}
      style={{
        display: 'inline-block', fontSize: 9, fontWeight: 'bold',
        padding: '0 5px', borderRadius: CHIP_RADIUS, lineHeight: '14px',
        color: fg, background: bg, border: `1px solid ${border}`, whiteSpace: 'nowrap',
        fontFamily: opts.mono ? CODE_FONT : undefined,
      }}
    >
      {label}
    </span>
  );

  // Chips stay on one line — the table scrolls horizontally instead of growing
  // rows taller, so every row keeps a uniform height.
  const chipRow = (children: React.ReactNode) => (
    <div style={{ display: 'flex', flexWrap: 'nowrap', gap: 3, alignItems: 'center', whiteSpace: 'nowrap' }}>{children}</div>
  );

  const emDash = <span style={{ color: '#ccc' }}>—</span>;

  // Origin — customer/supplier source only (SO + PO), as badges.
  const originCell = (b: Batch) => {
    const chips: React.ReactNode[] = [];
    if (b.sales_order_code) chips.push(<OriginChip kind="so" code={b.sales_order_code} />);
    if (b.po_number) chips.push(<OriginChip kind="po" code={b.po_number}
      title={b.vendor_lot ? `Supplier Lot: ${b.vendor_lot}` : undefined} />);
    return chips.length ? chipRow(chips.map((c, i) => <React.Fragment key={i}>{c}</React.Fragment>)) : emDash;
  };

  // WO / MO / PR — internal production origin, one column each so a lot with
  // more than one of them doesn't crowd a single cell.
  const woCell = (b: Batch) => b.wo_code ? <OriginChip kind="wo" code={b.wo_code} prefix={false} truncate /> : emDash;
  const moCell = (b: Batch) => b.mo_code ? <OriginChip kind="mo" code={b.mo_code} prefix={false} truncate /> : emDash;
  const prCell = (b: Batch) => b.production_run_code ? <OriginChip kind="pr" code={b.production_run_code} truncate /> : emDash;

  // WO/MO/PR share one fixed width so the three origin columns line up — codes are
  // clipped with an ellipsis and pop out unclipped on hover (Chip's truncate prop).
  const ORIGIN_COL_W = 150;

  // Attributes (size/combo/shade chips, split out of the Item column) gets its own
  // width so a row with all three isn't cramped.
  const ATTRS_COL_W = 220;

  // Location — Store / Zone / Bin as distinct badges (root-first hierarchy).
  const LOC_LEVEL = [
    { fg: '#33506e', bg: '#e2e9f2', border: '#a8bcd0' },  // Store (warehouse)
    { fg: '#2e6070', bg: '#e2eef0', border: '#a8ccd0' },  // Zone
    { fg: '#3a6b2a', bg: '#e8f0e2', border: '#b8d0a8' },  // Bin
  ];
  const locationCell = (b: Batch) => {
    const path = b.location_path && b.location_path.length ? b.location_path : (b.location_name ? [b.location_name] : []);
    if (!path.length) return emDash;
    return chipRow(path.map((name, i) => {
      const lvl = LOC_LEVEL[Math.min(i, LOC_LEVEL.length - 1)];
      return <React.Fragment key={i}>{chip(name, lvl.fg, lvl.bg, lvl.border)}</React.Fragment>;
    }));
  };

  // Created — date on line 1, created-by as a small chip underneath.
  const createdCell = (b: Batch) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, lineHeight: 1.2, alignItems: 'flex-start' }}>
      <span>{tzDate(b.created_at)}</span>
      {b.created_by && chip(b.created_by, '#555', '#eceae2', '#c4c2ba')}
    </div>
  );

  // Product — item code on line 1, then what the lot actually IS as chips: size
  // (from the lot's stamped bom_size_snapshot), combo and shade (from the producing
  // MO's variant attributes). Same identity vocabulary as the staging/completion
  // One chip for the lot's quality grade in both themes. The vocabulary comes
  // from rejectDisplay so a rejected lot reads the same here as on the
  // completion log that rejected it.
  const qualityChip = (b: any) => {
    const label = rejectGradeLabel(b.quality_status);
    if (!label) return null;
    return (
      <StatusChip
        status={b.quality_status}
        label={label}
        tint
        style={{ marginLeft: 5 }}
        title={b.quality_status === 'REJECT_USABLE'
          ? 'Rejected but still usable — out of availability planning, still offered in consumption pickers'
          : undefined}
      />
    );
  };

  // Product — just the item code. Size/combo/shade identity moved to its own
  // Attributes column (attrsCell below) so it isn't cramped under the item.
  const productCell = (b: Batch) => <span>{batchItemCode(b)}</span>;

  // Attributes — what the lot actually IS: size (from the lot's stamped
  // bom_size_snapshot), combo and shade (from the producing MO's variant
  // attributes). Same identity vocabulary as the staging/completion lot pickers —
  // see components/shared/LotChips.tsx for the label rules.
  const attrsCell = (b: Batch) => {
    const sz = lotSizeText(b);
    const combo = lotComboLabel(b);
    const shade = lotColorLabel(b);
    if (!sz && !combo && !shade) return emDash;
    return chipRow(
      <>
        {sz && <VariantChip kind="size" title={`Size: ${sz}`}>{sz}</VariantChip>}
        {combo && <VariantChip kind="combo" title={`Combo: ${combo}`}>{combo}</VariantChip>}
        {shade && (shade.pending
          ? <VariantChip kind="pending" title={`Shade pending lab dip approval: ${shade.label}`}>{shade.label} (pending)</VariantChip>
          : <VariantChip kind="color" swatch={shade.hex} title={`Color: ${shade.label}`}>{shade.label}</VariantChip>)}
      </>,
    );
  };

  // Notes — single line, ellipsised. Free text would otherwise stretch the
  // (now nowrap) table arbitrarily wide; full text stays on hover.
  const notesCell = (b: Batch) => (
    b.notes
      ? <span title={b.notes} style={{ display: 'block', maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }}>{b.notes}</span>
      : EMPTY_DASH
  );

  // Remaining — value with the green (or gray, if depleted) status dot pinned to
  // the far right so every row's dot aligns in a column.
  // The lot's counted alt figure (a carton's pieces, a hand-made lot's count) — only
  // while stock is left: a dispatched carton's count no longer sits anywhere.
  const remainingAlt = (b: Batch) =>
    b.alt_qty != null && b.alt_unit && !isDepleted(b) ? formatAlt(Number(b.alt_qty), b.alt_unit) : '';
  const remainingCell = (b: Batch) => (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
      <span>
        {b.remaining != null ? Number(b.remaining).toFixed(2) : '—'}
        {remainingAlt(b) && <span style={{ color: '#666', fontSize: '0.9em' }}> · {remainingAlt(b)}</span>}
      </span>
      <span style={{
        display: 'inline-block', width: 7, height: 7, borderRadius: '50%', flexShrink: 0,
        background: isDepleted(b) ? '#b8b8b8' : '#3a9b3a',
        border: isDepleted(b) ? '1px solid #999' : '1px solid #2a7a2a',
      }} />
    </div>
  );

  // Stage classification purely from the batch-number prefix — the manufacturing
  // completion route stamps GR- (goods receipt), BM- (beam), GRG- (greige/weaving),
  // DYE- (dyed lot), LOT-/BAT- (generic). Colors mirror the work-center chip
  // palette used elsewhere (getChipStyle in WorkOrderPanel.tsx) for consistency.
  type StageMeta = { label: string; bg: string; fg: string; border: string; icon: string };
  const STAGE_META: Record<string, StageMeta> = {
    GR:  { label: 'Goods Receipt', bg: '#fdf3d8', fg: '#7a4500', border: '#e0c080', icon: 'bi-truck' },
    BM:  { label: 'Beam',          bg: '#fce8ff', fg: '#660088', border: '#dda8f0', icon: 'bi-record-circle' },
    GRG: { label: 'Greige',        bg: '#e8d8ff', fg: '#440099', border: '#c4a8ee', icon: 'bi-layers' },
    DYE: { label: 'Dyed Lot',      bg: '#cce4ff', fg: '#004b99', border: '#99c4ee', icon: 'bi-droplet-half' },
    PACK:{ label: 'Packaging',     bg: '#d4f0d4', fg: '#005500', border: '#99cc99', icon: 'bi-box-seam' },
    RCY: { label: 'Recycled',      bg: '#ffe8cc', fg: '#8a4b00', border: '#e6b980', icon: 'bi-arrow-repeat' },
  };
  const DEFAULT_STAGE: StageMeta = { label: 'Lot', bg: '#e4e2dc', fg: '#444444', border: '#c4c2ba', icon: 'bi-tag' };
  const classifyLot = (batchNumber?: string | null): StageMeta => {
    const prefix = (batchNumber || '').split('-')[0].toUpperCase();
    return STAGE_META[prefix] || DEFAULT_STAGE;
  };

  // Flatten a recursive tree into left-to-right levels via BFS, so each level
  // renders as one column of connected boxes regardless of branching.
  const levelsFrom = (roots: any[], getChildren: (n: any) => any[]): any[][] => {
    const levels: any[][] = [];
    let frontier = roots;
    let guard = 0;
    while (frontier.length && guard < 6) {
      levels.push(frontier);
      frontier = frontier.flatMap(getChildren);
      guard++;
    }
    return levels;
  };

  const renderExpandedPanel = (b: Batch) => {
    const state = rowTraceData[b.id];
    const fnt: React.CSSProperties = { fontFamily: xpFont, fontSize: 11 };
    const focalMeta = classifyLot(b.batch_number);

    // Ancestor levels: level 0 = immediate inputs, deepest last — reversed for
    // left-to-right display (oldest/rawest material first).
    const backLevels = levelsFrom(state?.traceBack?.inputs || [], (n: any) => n.inputs || []);
    const ancestorLevels = [...backLevels].reverse();

    // Descendant levels: level 0 = immediate consumption edges.
    const fwdLevels = levelsFrom(state?.forward?.consumptions || [], (e: ForwardEdge) => e.child?.consumptions || []);
    const lastFwdBatches = fwdLevels.length ? fwdLevels[fwdLevels.length - 1].map((e: ForwardEdge) => e.output_batch_number) : [];
    const showPackagingGhost = focalMeta === STAGE_META.DYE && fwdLevels.length === 0;
    const showPackagingContinuation = lastFwdBatches.some((n: string | null) => classifyLot(n) === STAGE_META.DYE);

    const NodeBox = ({ meta, title, subtitle, tag, ghost, focal }: {
      meta: StageMeta; title: React.ReactNode; subtitle?: React.ReactNode; tag?: React.ReactNode;
      ghost?: boolean; focal?: boolean;
    }) => (
      <div style={{
        ...fnt,
        minWidth: 128, maxWidth: 168,
        border: `1px solid ${ghost ? '#c8c8c8' : meta.border}`,
        borderStyle: ghost ? 'dashed' : 'solid',
        borderWidth: focal ? 2 : 1,
        background: ghost ? ('#f0ede4') : meta.bg,
        opacity: ghost ? 0.75 : 1,
        boxShadow: focal ? '0 0 0 2px rgba(0,88,230,0.25)' : '1px 1px 2px rgba(0,0,0,0.15)',
        padding: '5px 8px',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 8, fontWeight: 'bold', textTransform: 'uppercase', color: ghost ? '#999' : meta.fg, letterSpacing: 0.3, marginBottom: 2 }}>
          <i className={`bi ${meta.icon}`} />
          {meta.label}
        </div>
        <div style={{ fontWeight: 'bold', color: ghost ? '#999' : '#000', fontStyle: ghost ? 'italic' : 'normal', wordBreak: 'break-word' }}>
          {title}
        </div>
        {subtitle && <div style={{ color: '#666', fontSize: 9, marginTop: 1 }}>{subtitle}</div>}
        {tag && <div style={{ color: '#888', fontSize: 9, marginTop: 1 }}>{tag}</div>}
      </div>
    );

    const Connector = () => (
      <div style={{ display: 'flex', alignItems: 'center', color: '#aaa', fontSize: 16, flexShrink: 0, alignSelf: 'center' }}>
        <i className="bi bi-chevron-right" />
      </div>
    );

    const Column = ({ children }: { children: React.ReactNode }) => (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, justifyContent: 'center' }}>{children}</div>
    );

    return (
      <ExpandedRowPanel style={{
        padding: '12px 14px',
        whiteSpace: 'normal',   // table rows are nowrap; lineage boxes wrap normally
        ...fnt,
      }}>
        <div style={{ fontWeight: 'bold', color: '#555', fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 8 }}>
          Lineage
        </div>
        {state?.loading ? (
          <div style={{ color: '#888', padding: 8 }}>Loading lineage...</div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'stretch', gap: 8, overflowX: 'auto', paddingBottom: 4 }}>
            {/* Ancestors: rawest material first, flowing toward the focal lot */}
            {ancestorLevels.map((level, li) => (
              <React.Fragment key={`anc-${li}`}>
                <Column>
                  {level.map((n: any, ni: number) => {
                    const meta = classifyLot(n.batch.batch_number);
                    return (
                      <NodeBox
                        key={`${n.batch.id}-${ni}`}
                        meta={meta}
                        title={n.batch.batch_number}
                        subtitle={n.batch.item_code || itemMap[n.batch.item_id]?.code}
                        tag={n.batch.po_number
                          ? `PO ${n.batch.po_number}`
                          : n.qty_consumed != null
                            ? `${n.qty_consumed} used${n.mo_code ? ` in ${n.mo_code}` : ''}`
                            : undefined}
                      />
                    );
                  })}
                </Column>
                <Connector />
              </React.Fragment>
            ))}

            {/* Focal lot — this row */}
            <NodeBox
              focal
              meta={focalMeta}
              title={b.batch_number}
              subtitle={batchItemCode(b)}
              tag={b.remaining != null ? `${Number(b.remaining).toFixed(2)}${remainingAlt(b) ? ` · ${remainingAlt(b)}` : ""} remaining` : undefined}
            />

            {/* Descendants: what this lot became, hop by hop */}
            {fwdLevels.map((level, li) => (
              <React.Fragment key={`fwd-${li}`}>
                <Connector />
                <Column>
                  {level.map((e: ForwardEdge, ei: number) => {
                    if (!e.output_batch_number) {
                      return (
                        <NodeBox
                          key={e.id || ei}
                          ghost
                          meta={DEFAULT_STAGE}
                          title="Consumed"
                          subtitle={e.mo_code || undefined}
                          tag={`${e.qty_consumed} used — no output lot`}
                        />
                      );
                    }
                    const meta = classifyLot(e.output_batch_number);
                    return (
                      <NodeBox
                        key={e.id || ei}
                        meta={meta}
                        title={e.output_batch_number}
                        subtitle={e.mo_code || undefined}
                        tag={`${e.qty_consumed} used`}
                      />
                    );
                  })}
                </Column>
              </React.Fragment>
            ))}

            {/* Future stage placeholder — Packaging isn't tracked as lots yet */}
            {(showPackagingGhost || showPackagingContinuation) && (
              <>
                <Connector />
                <NodeBox ghost meta={STAGE_META.PACK} title="Packaging" tag="Coming soon" />
              </>
            )}

            {!ancestorLevels.length && !fwdLevels.length && !showPackagingGhost && (
              <div style={{ color: '#bbb', fontStyle: 'italic', alignSelf: 'center', padding: '0 8px' }}>
                No linked lots — nothing consumed to make this, not yet consumed by anything.
              </div>
            )}
          </div>
        )}
      </ExpandedRowPanel>
    );
  };

  // ── Styles ────────────────────────────────────────────────────────────────
  const xpBevel: React.CSSProperties = sharedXpBevel();


  const xpBtn = (extra: React.CSSProperties = {}): React.CSSProperties =>
    xpBtnBase(extra);

  const xpInput: React.CSSProperties = xpInputBase();

  // minWidth + nowrap: cells never wrap, the table scrolls sideways instead. Keeps
  // multi-chip rows (Product / WO-MO-PR / Location) one line tall.
  const TABLE_MIN_W = 1500 + ATTRS_COL_W;

  const xpTable: React.CSSProperties = {
    fontFamily: xpFont, fontSize: '11px', width: '100%', minWidth: TABLE_MIN_W,
    borderCollapse: 'collapse', whiteSpace: 'nowrap',
  };

  const xpTd = (alt: boolean): React.CSSProperties => ({
    border: '1px solid #c8c8c8', padding: '2px 6px',
    background: lvZebra(alt ? 1 : 0), verticalAlign: 'middle',
  });

  const colSpan = 15; // Chevron, Lot Number, Item, Item Name, Ends, Attributes, Origin, WO, MO, PR, Location, Remaining, Notes, Created, Actions

  // Fixed row height keeps the table visually even despite multi-badge cells.
  const ROW_H = 40;

  return (
    <div className="fade-in" style={pageFillStyle}>
      <div style={{ ...xpBevel, display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          {/* ── Lot type tabs — classifies by the process that produced the lot ── */}
          <Tabs<string> tabs={lotTypeTabs} activeKey={lotTypeTab} onChange={handleLotTypeTabChange} />
          {/* ── Filter/search bar + actions ── */}
          <div style={xpToolbar({ padding: '6px 8px' })}>
            <SearchField value={searchInput} onChange={setSearch} placeholder="Search lot, item, WO/MO/PR, SO..." width={240} />
            <span style={{ fontFamily: xpFont, fontSize: 11 }}>Item:</span>
            <div style={{ width: 200, flexShrink: 0 }}>
              <SearchableSelect options={itemFilterOptions} value={itemFilter} onChange={setItemFilter} placeholder="All Items" size="sm" />
            </div>
            <span style={{ fontFamily: xpFont, fontSize: 11 }}>Category:</span>
            <TreeSelect
              options={catTreeOptions}
              value={selectedCat}
              onChange={setSelectedCat}
              allowEmpty
              emptyLabel="All Categories"
              style={{ width: 180 }}
            />
            <span style={{ fontFamily: xpFont, fontSize: 11 }}>Location:</span>
            <TreeSelect
              options={locationTree}
              value={locationFilter}
              onChange={setLocationFilter}
              allowEmpty
              emptyLabel="All Locations"
              placeholder="All Locations"
              style={{ width: 200 }}
            />
            <span style={{ fontFamily: xpFont, fontSize: 11 }}>Status:</span>
            <FilterChipBar
              options={LOT_STATUS_FILTERS}
              value={statusFilter}
              onChange={v => setStatusFilter(v as '' | 'active' | 'depleted')}
            />
            <span style={{ display: 'inline-flex', gap: 4, marginLeft: 'auto' }}>
              <RefreshButton onClick={fetchBatches} />
              <ColumnsButton table="lots" />
              <ExportExcelButton<Batch> grant="lot.export" filename="lots" fetchRows={fetchAll} disabled={!total} columns={[
                { label: 'Lot Number', value: b => b.batch_number },
                { label: 'Item Code', value: b => batchItemCode(b) },
                { label: 'Item Name', value: b => b.item_name },
                { label: 'Size', value: b => b.bom_size_snapshot?.label || b.bom_size_snapshot?.size_name },
                { label: 'Variant', value: b => (b.variant_attributes || []).map(a => a.value).join(', ') },
                { label: 'Color', value: b => [b.color_code, b.color_name].filter(Boolean).join(' ') || b.labdip_variant_code },
                { label: 'Ends', value: b => b.ends },
                { label: 'Quality', value: b => b.quality_status },
                { label: 'Vendor Lot', value: b => b.vendor_lot },
                { label: 'PO', value: b => b.po_number },
                { label: 'WO', value: b => b.wo_code },
                { label: 'MO', value: b => b.mo_code },
                { label: 'Production Run', value: b => b.production_run_code },
                { label: 'Sales Order', value: b => b.sales_order_code },
                { label: 'Location', value: b => (b.location_path || []).join(' / ') || b.location_name },
                { label: 'Remaining', value: b => b.remaining },
                { label: 'Remaining (alt unit)', value: b => remainingAlt(b) || null },
                { label: 'Notes', value: b => b.notes },
                { label: 'Created', value: b => xlsDateTime(b.created_at) },
                { label: 'Created By', value: b => b.created_by },
              ]} />
              {canCreate && <ToolbarButton tone="create" icon="bi-plus" onClick={() => setIsCreateOpen(true)}>New Lot</ToolbarButton>}
            </span>
          </div>

          {/* ── Table ── */}
          <div style={{ flex: 1, overflowY: 'auto', overflowX: 'auto', minHeight: 0, background: '#ffffff', scrollbarGutter: 'stable' } as React.CSSProperties}>
            <ResizableTable data-cols="lots" style={xpTable}>
              <thead style={lvThead()}>
                <tr>
                  <th style={{ ...lvTh(), width: 20 }}></th>
                  <SortableTh sort={sort} colKey="lot" onSort={toggleSort} style={lvTh()}>Lot Number</SortableTh>
                  <SortableTh sort={sort} colKey="product" onSort={toggleSort} style={lvTh()}>Item</SortableTh>
                  <SortableTh sort={sort} colKey="itemName" onSort={toggleSort} style={lvTh()}>Item Name</SortableTh>
                  <SortableTh sort={sort} colKey="ends" onSort={toggleSort} style={{ ...lvTh(), textAlign: 'right' }}>Ends</SortableTh>
                  <th style={{ ...lvTh(), width: ATTRS_COL_W, maxWidth: ATTRS_COL_W }}>Attributes</th>
                  <SortableTh sort={sort} colKey="origin" onSort={toggleSort} style={lvTh()}>Origin</SortableTh>
                  <SortableTh sort={sort} colKey="wo" onSort={toggleSort} style={{ ...lvTh(), width: ORIGIN_COL_W, maxWidth: ORIGIN_COL_W }}>WO</SortableTh>
                  <SortableTh sort={sort} colKey="mo" onSort={toggleSort} style={{ ...lvTh(), width: ORIGIN_COL_W, maxWidth: ORIGIN_COL_W }}>MO</SortableTh>
                  <SortableTh sort={sort} colKey="pr" onSort={toggleSort} style={{ ...lvTh(), width: ORIGIN_COL_W, maxWidth: ORIGIN_COL_W }}>PR</SortableTh>
                  <SortableTh sort={sort} colKey="location" onSort={toggleSort} style={lvTh()}>Location</SortableTh>
                  <SortableTh sort={sort} colKey="remaining" onSort={toggleSort} style={{ ...lvTh(), textAlign: 'right' }}>Remaining</SortableTh>
                  <SortableTh sort={sort} colKey="notes" onSort={toggleSort} style={lvTh()}>Notes</SortableTh>
                  <SortableTh sort={sort} colKey="created" onSort={toggleSort} style={lvTh()}>Created</SortableTh>
                  <th style={{ ...lvTh(), borderRight: 'none' }}></th>
                </tr>
              </thead>
              <tbody ref={listBodyRef}>
                {loading && <TableSkeleton rows={SKEL_PAGE_ROWS} cols={skel.cols ?? colSpan} tdStyle={xpTd(false)} rowHeight={skel.rowHeight} fillHeight={skel.fillHeight} />}
                {!loading && batches.length === 0 && (
                  <TableEmpty colSpan={colSpan} tdStyle={xpTd(false)} message="No lots found." />
                )}
                {sortedBatches.map((b, i) => (
                  <Fragment key={b.id}>
                    <tr
                      key={b.id}
                      style={{ background: expandedRows[b.id] ? rowStateBg('expanded') : lvZebra(i), cursor: 'pointer', color: isDepleted(b) ? '#9a9a9a' : undefined, height: ROW_H }}
                      onClick={() => toggleExpand(b)}
                      title={isDepleted(b) ? 'Depleted lot — 0 remaining' : 'Show lot lineage'}
                    >
                      <ExpanderCell expanded={!!expandedRows[b.id]} onToggle={() => toggleExpand(b)} label="lot lineage"
                        tdStyle={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }} />
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>
                        <strong>{b.batch_number}</strong>
                        {qualityChip(b)}
                        {b.label_printed_at && (
                          <span style={{ marginLeft: 4 }}>
                            <PrintChip variant="green" label="Label" title={`Label printed ${tzDateTime(b.label_printed_at)}`} />
                          </span>
                        )}
                      </td>
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{productCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{b.item_name || itemMap[b.item_id]?.name || '—'}</td>
                      <td style={{ ...xpTd(i % 2 === 1), textAlign: 'right', background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{b.ends ?? '-'}</td>
                      <td style={{ ...xpTd(i % 2 === 1), width: ATTRS_COL_W, maxWidth: ATTRS_COL_W, background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{attrsCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{originCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), width: ORIGIN_COL_W, maxWidth: ORIGIN_COL_W, overflow: 'hidden', background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{woCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), width: ORIGIN_COL_W, maxWidth: ORIGIN_COL_W, overflow: 'hidden', background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{moCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), width: ORIGIN_COL_W, maxWidth: ORIGIN_COL_W, overflow: 'hidden', background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{prCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{locationCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), textAlign: 'right', background: expandedRows[b.id] ? rowStateBg('expanded') : undefined, whiteSpace: 'nowrap' }}>{remainingCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{notesCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }}>{createdCell(b)}</td>
                      <td style={{ ...xpTd(i % 2 === 1), whiteSpace: 'nowrap', textAlign: 'right', background: expandedRows[b.id] ? rowStateBg('expanded') : undefined }} onClick={e => e.stopPropagation()}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}>
                          {canSplit && !isRejectGrade(b.quality_status) && (b.remaining ?? 0) > 0 && (
                            <XPActionButton tone="neutral" icon="bi-scissors" title={SPLIT_TITLE} onClick={() => openSplit(b)} />
                          )}
                          {canQcReject && !isRejectGrade(b.quality_status) && b.quality_status !== 'DISPOSED' && (
                            <XPActionButton tone="warning" icon="bi-slash-circle" title={REJECT_TITLE} onClick={() => openReject(b)} />
                          )}
                          {(canDelete || canQcReject) && isRejectGrade(b.quality_status) && (b.remaining ?? 0) > 0 && (
                            <XPActionButton tone="danger" icon="bi-trash" title={DISPOSE_TITLE} onClick={() => openDispose(b)} />
                          )}
                          {(canPrintLabel || canChangeSize || canDelete) && <MenuTriggerButton onClick={e => toggle(b.id, e)} />}
                        </div>
                      </td>
                    </tr>
                    {expandedRows[b.id] && (
                      <tr key={`${b.id}-detail`}>
                        <td colSpan={colSpan} style={{ padding: 0 }}>
                          {renderExpandedPanel(b)}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </ResizableTable>
          </div>
          <Pager page={page} total={total} pageSize={PAGE_SIZE} onPageChange={setPage} hideWhenEmpty />
        </div>

      {/* ── Create Modal ── */}
      {isCreateOpen && (
        <ModalWrapper
          isOpen={isCreateOpen}
          onClose={() => setIsCreateOpen(false)}
          title="New Lot"
          size="sm"
          modeless
          footer={<>
            <button style={xpBtn()} className={XP_BTN} onClick={() => setIsCreateOpen(false)}>Cancel</button>
            <button style={xpBtn()} className={XP_BTN} onClick={handleCreate} disabled={creating}>
              {creating ? 'Creating...' : 'Create Lot'}
            </button>
          </>}
        >
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Item</label>
            <div className="mt-1">
              <SearchableSelect
                options={createItemOptions}
                value={createItemId}
                onChange={onCreateItemChange}
                onSearch={onSearchCreateItem}
                placeholder="Search item..."
                size="sm"
              />
            </div>
          </div>
          <div className="mb-3 d-flex gap-2">
            <div style={{ flex: 1 }}>
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>Ends (optional)</label>
              <input
                type="number"
                min={0}
                step={1}
                style={{ ...xpInput, width: '100%', height: 22 }}
                value={createEnds}
                onChange={e => setCreateEnds(e.target.value)}
                placeholder="—"
              />
            </div>
            <div style={{ flex: 1 }}>
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>Size (optional)</label>
              <select
                style={{ ...xpInput, width: '100%', height: 22 }}
                value={createSizeId}
                onChange={e => setCreateSizeId(e.target.value)}
              >
                <option value="">—</option>
                {[...sizes].sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
                  .map((sz: any) => <option key={sz.id} value={sz.id}>{sz.name}</option>)}
              </select>
            </div>
          </div>
          {createAttrs.map((attr: any) => (
            <div className="mb-3" key={attr.id}>
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>{attr.name} (optional)</label>
              <select
                style={{ ...xpInput, width: '100%', height: 22 }}
                value={createAttrIds.find(vid => attr.values.some((v: any) => v.id === vid)) || ''}
                onChange={e => setCreateAttrValue(e.target.value, attr)}
              >
                <option value="">—</option>
                {(attr.values || []).map((v: any) => <option key={v.id} value={v.id}>{v.value}</option>)}
              </select>
            </div>
          ))}
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Color Code (optional)</label>
            <div className="mt-1">
              <SearchableSelect
                options={createColorOpts.map((c: any) => ({ value: String(c.id), label: c.code, subLabel: c.name }))}
                value={createColorId}
                onChange={setCreateColorId}
                onSearch={searchCreateColor}
                placeholder="Search color library..."
                size="sm"
              />
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Quantity{createItem?.uom ? ` (${createItem.uom})` : ''} (optional)</label>
            <input
              type="number"
              min={0}
              step="any"
              style={{ ...xpInput, width: '100%', height: 22 }}
              value={createQty}
              onChange={e => setCreateQty(e.target.value)}
              placeholder={createDerivedQty !== null ? String(createDerivedQty) : '0'}
            />
            <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
              Books the lot into stock at the location below. Leave blank to create an empty lot (attributes and color code need a quantity).
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Alt Qty (optional)</label>
            <div style={{ display: 'flex', gap: 4 }}>
              <input
                type="number"
                min={0}
                step="any"
                style={{ ...xpInput, flex: 1, minWidth: 0, height: 22 }}
                value={createAltQty}
                onChange={e => setCreateAltQty(e.target.value)}
                placeholder="0"
              />
              <select
                style={{ ...xpInput, height: 22 }}
                value={createAltUom}
                onChange={e => { setCreateAltUom(e.target.value); setCreateAltFactor(''); }}
              >
                <option value="">Unit</option>
                {uoms.map((u: any) => <option key={u.id} value={u.name}>{u.name}</option>)}
              </select>
              {createAltFactors.length > 0 && (
                <select
                  style={{ ...xpInput, height: 22 }}
                  value={createAltFactor}
                  onChange={e => setCreateAltFactor(e.target.value)}
                  title={`How much one ${createAltUom} is`}
                >
                  <option value="">1 {createAltUom} = ?</option>
                  {createAltFactors.map((f: any) => (
                    <option key={f.id} value={String(parseFloat(f.value))}>
                      1 {createAltUom} = {parseFloat(f.value)} {f.to_uom_name || 'Yard'}{f.label ? ` (${f.label})` : ''}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <div style={{ fontFamily: xpFont, fontSize: 10, color: createAltQtyNum > 0 && createQty === '' && createDerivedQty === null ? '#a00' : '#555', marginTop: 2 }}>
              {createAltQtyNum > 0 && createQty === ''
                ? (createDerivedQty !== null
                    ? `≈ ${createDerivedQty} ${createItem?.uom || ''} booked from the alt qty — type the weight above to use the scale reading instead.`
                    : createAltFactor
                      ? `Can't convert to ${createItem?.uom || 'the stock unit'}: set g/y on the item, or enter the weight above.`
                      : 'Pick the factor to derive the weight, or enter the weight above.')
                : 'Counted pieces stored beside the weight, e.g. 12 Pcs.'}
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Location{createEffQty > 0 ? '' : ' (optional)'}</label>
            <div className="mt-1">
              <TreeSelect
                options={locationPickerTree}
                value={createLocId}
                onChange={setCreateLocId}
                allowEmpty
                emptyLabel="-- Select Location --"
                size="sm"
                style={{ width: '100%' }}
              />
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Supplier lot (optional)</label>
            <input
              style={{ ...xpInput, width: '100%' }}
              value={createVendorLot}
              onChange={e => setCreateVendorLot(e.target.value)}
              placeholder="Supplier's lot number"
            />
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Notes (optional)</label>
            <textarea
              style={{ ...xpInput, width: '100%', height: 60, resize: 'vertical' }}
              value={createNotes}
              onChange={e => setCreateNotes(e.target.value)}
              placeholder="Optional notes..."
            />
          </div>
        </ModalWrapper>
      )}

      {/* ── QC Reject Modal ── */}
      {rejectBatch && (() => {
        const rem = Number(rejectBatch.remaining ?? 0);
        const q = parseFloat(rejectQty);
        const partial = rejectQty !== '' && !isNaN(q) && q > 0 && q < rem - 1e-9;
        const goodLeft = partial ? rem - q : 0;
        return (
        <ModalWrapper
          isOpen={!!rejectBatch}
          onClose={() => setRejectBatch(null)}
          title={`Reject Lot ${rejectBatch.batch_number}`}
          size="sm"
          modeless
          footer={<>
            <button style={xpBtn()} className={XP_BTN} onClick={() => setRejectBatch(null)}>Cancel</button>
            <button
              style={xpBtn({ ...BTN_TONES.danger })}
              className={XP_BTN}
              onClick={handleReject}
              disabled={rejecting}
            >
              {rejecting ? 'Rejecting...' : partial ? 'Reject Portion' : 'Reject Whole Lot'}
            </button>
          </>}
        >
          <div className="mb-2" style={{ fontFamily: xpFont, fontSize: 11 }}>
            <strong>{batchItemCode(rejectBatch)}</strong>
            {rejectBatch.remaining != null && <> — {rem.toFixed(2)} remaining</>}
            {rejectBatch.mo_code && <> (MO {rejectBatch.mo_code})</>}
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Reject quantity</label>
            <input
              type="number"
              min={0}
              max={rem}
              step="any"
              style={{ ...xpInput, width: '100%', height: 22 }}
              value={rejectQty}
              onChange={e => setRejectQty(e.target.value)}
            />
            <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
              {partial
                ? `Splits off ${q.toFixed(2)} into a REJECTED sub-lot; ${goodLeft.toFixed(2)} stays active.`
                : 'Full quantity — rejects the whole lot.'}
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Move to defect store</label>
            <div className="mt-1">
              <TreeSelect
                options={locationPickerTree}
                value={rejectLocId}
                onChange={setRejectLocId}
                allowEmpty
                emptyLabel="Auto (routed by work centre / item)"
                size="sm"
                style={{ width: '100%' }}
              />
            </div>
            <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
              {rejectLocId
                ? `Rejected stock is transferred out of ${rejectBatch.location_name || 'its current location'} into the selected store.`
                : 'Routed automatically: the producing work centre’s reject location (inherited from its group/type), then the item’s default. With none configured the stock stays put, flagged.'}
            </div>
          </div>
          <div className="mb-3">
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, ...({ fontFamily: xpFont, fontSize: 11 }) }}>
              <input type="checkbox" checked={rejectUsable} onChange={e => setRejectUsable(e.target.checked)} />
              Still usable (downgrade, not scrap)
            </label>
            <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
              {rejectUsable
                ? 'Quarantined and out of availability planning, but still offered in consumption and staging pickers — a rejected beam can be re-mounted for certain items.'
                : 'Scrap-bound: excluded from availability and from every consumption picker.'}
            </div>
          </div>
          <div className="mb-3" style={{ fontFamily: xpFont, fontSize: 10, color: '#663300' }}>
            {partial
              ? `The rejected ${q.toFixed(2)} moves to a new REJECTED sub-lot (excluded from availability/consumption) and is physically pulled out; the rest stays GOOD. If produced by a work order, that qty returns to the MO's progress — add a WO to refill.`
              : `The lot is marked REJECTED: it stays in stock but is excluded from availability and consumption. If it was produced by a work order log, that quantity is returned to the MO's progress — create a new WO to refill the shortfall.`}
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Reason</label>
            <textarea
              style={{ ...xpInput, width: '100%', height: 50, resize: 'vertical' }}
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              placeholder="Defect, shade off, width out of spec..."
            />
          </div>
        </ModalWrapper>
        );
      })()}

      {/* ── Split Modal ── */}
      {splitBatch && (() => {
        const rem = Number(splitBatch.remaining ?? 0);
        const q = parseFloat(splitQty);
        const valid = !isNaN(q) && q > 0 && q < rem - 1e-9;
        const origLeft = valid ? rem - q : rem;
        return (
        <ModalWrapper
          isOpen={!!splitBatch}
          onClose={() => setSplitBatch(null)}
          title={`Split Lot ${splitBatch.batch_number}`}
          size="sm"
          modeless
          footer={<>
            <button style={xpBtn()} className={XP_BTN} onClick={() => setSplitBatch(null)}>Cancel</button>
            <button
              style={xpBtn({ background: 'linear-gradient(to bottom, #ffffff, #d4d0c8)', fontWeight: 'bold' })}
              className={XP_BTN}
              onClick={handleSplit}
              disabled={splitting || !valid}
            >
              {splitting ? 'Splitting...' : 'Split & Print Label'}
            </button>
          </>}
        >
          <div className="mb-2" style={{ fontFamily: xpFont, fontSize: 11 }}>
            <strong>{batchItemCode(splitBatch)}</strong>
            {splitBatch.remaining != null && <> — {rem.toFixed(2)} remaining</>}
            {splitBatch.alt_qty != null && <> · {Number(splitBatch.alt_qty)} {splitBatch.alt_unit || ''}</>}
          </div>
          {splitBatch.alt_qty != null && (
            <div className="mb-3">
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>Count to peel off ({splitBatch.alt_unit || 'alt unit'})</label>
              <input
                type="number"
                min={0}
                max={Number(splitBatch.alt_qty)}
                step="any"
                style={{ ...xpInput, width: '100%', height: 22 }}
                value={splitAlt}
                onChange={e => onSplitAltChange(e.target.value)}
                placeholder={`0 – ${Number(splitBatch.alt_qty)}`}
              />
              <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
                Fills the weight below in proportion — weigh the piece and correct it. Left blank, the count is split by weight.
              </div>
            </div>
          )}
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Quantity to peel off{splitBatch.alt_qty != null ? ' (weighed)' : ''}</label>
            <input
              type="number"
              min={0}
              max={rem}
              step="any"
              style={{ ...xpInput, width: '100%', height: 22 }}
              value={splitQty}
              onChange={e => setSplitQty(e.target.value)}
              placeholder={`0 – ${rem.toFixed(2)}`}
            />
            <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
              {valid
                ? `Peels ${q.toFixed(2)} into a new GOOD lot; original keeps ${origLeft.toFixed(2)}.`
                : `Enter a qty between 0 and ${rem.toFixed(2)}.`}
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Reason (optional)</label>
            <textarea
              style={{ ...xpInput, width: '100%', height: 50, resize: 'vertical' }}
              value={splitReason}
              onChange={e => setSplitReason(e.target.value)}
              placeholder="Leftover after partial use..."
            />
          </div>
        </ModalWrapper>
        );
      })()}

      {/* ── Change Size Modal ── */}
      {sizeBatch && (
        <ModalWrapper
          isOpen={!!sizeBatch}
          onClose={() => setSizeBatch(null)}
          title={`Change Size — ${sizeBatch.batch_number}`}
          size="sm"
          modeless
          footer={<>
            <button style={xpBtn()} className={XP_BTN} onClick={() => setSizeBatch(null)}>Cancel</button>
            <button
              style={xpBtn({ background: 'linear-gradient(to bottom, #ffffff, #d4d0c8)', fontWeight: 'bold' })}
              className={XP_BTN}
              onClick={handleSizeChange}
              disabled={sizeSaving}
            >
              {sizeSaving ? 'Saving...' : 'Change Size'}
            </button>
          </>}
        >
          <div className="mb-2" style={{ fontFamily: xpFont, fontSize: 11 }}>
            <strong>{batchItemCode(sizeBatch)}</strong> — current size: {sizeBatch.bom_size_snapshot?.size_name || sizeBatch.bom_size_snapshot?.label || '—'}
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>New size</label>
            <select
              style={{ ...xpInput, width: '100%', height: 22 }}
              value={sizeId}
              onChange={e => setSizeId(e.target.value)}
            >
              <option value="">— (no size)</option>
              {[...sizes].sort((a: any, b: any) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
                .map((sz: any) => <option key={sz.id} value={sz.id}>{sz.name}</option>)}
            </select>
            <div style={{ fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 }}>
              Item and stock stay the same; only the lot's size changes.
            </div>
          </div>
          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Reason (optional)</label>
            <textarea
              style={{ ...xpInput, width: '100%', height: 50, resize: 'vertical' }}
              value={sizeReason}
              onChange={e => setSizeReason(e.target.value)}
              placeholder="Out of size range after dyeing..."
            />
          </div>
        </ModalWrapper>
      )}

      {/* ── Dispose / Reassign Modal (rejected lots) ── */}
      {disposeBatch && (() => {
        const rem = Number(disposeBatch.remaining ?? 0);
        const q = parseFloat(reassignQty);
        const reassign = disposeMode === 'reassign';
        const qtyOk = !isNaN(q) && q > 0 && q <= rem + 1e-9;
        const partial = qtyOk && q < rem - 1e-9;
        const canSubmit = reassign ? (!!reassignItemId && qtyOk) : rem >= 0;
        const targetItem: any = reassignItemId ? resolveReassignItem(reassignItemId) : null;
        const destName = reassignLocId
          ? ((locations || []).find((l: any) => String(l.id) === reassignLocId)?.name || '')
          : '';
        const hint = { fontFamily: xpFont, fontSize: 10, color: '#555', marginTop: 2 };
        const modeBtn = (mode: 'writeoff' | 'reassign', label: string, icon: string) => (
          <button
            type="button"
            onClick={() => setDisposeMode(mode)}
            style={xpBtn(disposeMode === mode ? { fontWeight: 'bold', background: 'linear-gradient(to bottom, #ffffff, #d4d0c8)' } : {})}
            className={XP_BTN}
          >
            <i className={`bi ${icon}`} style={{ marginRight: 4 }} />{label}
          </button>
        );
        return (
        <ModalWrapper
          isOpen={!!disposeBatch}
          onClose={() => setDisposeBatch(null)}
          title={`Dispose Rejected Lot ${disposeBatch.batch_number}`}
          size="sm"
          modeless
          footer={<>
            <button style={xpBtn()} className={XP_BTN} onClick={() => setDisposeBatch(null)}>Cancel</button>
            <button
              style={xpBtn(reassign ? { fontWeight: 'bold' } : { ...BTN_TONES.danger })}
              className={XP_BTN}
              onClick={handleDispose}
              disabled={disposing || !canSubmit}
            >
              {disposing ? 'Working...' : reassign ? 'Reassign Lot' : 'Write Off'}
            </button>
          </>}
        >
          <div className="mb-2" style={{ fontFamily: xpFont, fontSize: 11 }}>
            <strong>{batchItemCode(disposeBatch)}</strong>
            {disposeBatch.remaining != null && <> — {rem.toFixed(2)} remaining</>}
            {disposeBatch.location_name && <> at {disposeBatch.location_name}</>}
          </div>
          <div className="mb-3" style={{ display: 'flex', gap: 6 }}>
            {canDelete && modeBtn('writeoff', 'Write off', 'bi-trash')}
            {canQcReject && modeBtn('reassign', 'Assign to another item', 'bi-arrow-repeat')}
          </div>

          {!reassign && (
            <div className="mb-3" style={{ fontFamily: xpFont, fontSize: 10, color: '#663300' }}>
              The remaining {rem.toFixed(2)} is physically written off and deducted from stock on-hand, and the lot is marked DISPOSED. This cannot be undone.
            </div>
          )}

          {reassign && (<>
            <div className="mb-3" style={{ fontFamily: xpFont, fontSize: 10, color: '#663300' }}>
              Recycle instead of scrap: the goods move onto a new GOOD lot under the item below, so they are pickable and count in availability again. The rejection stays on the record — this lot keeps its reject grade and the new lot traces back to it.
            </div>
            <div className="mb-3">
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>Reassign to item</label>
              <div className="mt-1">
                <SearchableSelect
                  options={reassignItemOptions}
                  value={reassignItemId}
                  onChange={onReassignItemChange}
                  onSearch={onSearchReassignItem}
                  placeholder="Search item..."
                  size="sm"
                />
              </div>
              <div style={hint}>
                {targetItem
                  ? `New lot is created under ${targetItem.code}${targetItem.name ? ` — ${targetItem.name}` : ''}.`
                  : 'The product this rejected material will be cycled into.'}
              </div>
            </div>
            <div className="mb-3">
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>Quantity to reassign</label>
              <input
                type="number"
                min={0}
                max={rem}
                step="any"
                style={{ ...xpInput, width: '100%', height: 22 }}
                value={reassignQty}
                onChange={e => setReassignQty(e.target.value)}
                placeholder={`0 – ${rem.toFixed(2)}`}
              />
              <div style={hint}>
                {partial
                  ? `Moves ${q.toFixed(2)}; ${(rem - q).toFixed(2)} stays on the rejected lot for a later write-off.`
                  : qtyOk
                    ? 'Whole remaining balance — the rejected lot is left depleted.'
                    : `Enter a qty between 0 and ${rem.toFixed(2)}.`}
              </div>
            </div>
            <div className="mb-3">
              <label style={{ fontFamily: xpFont, fontSize: 11 }}>Move to location</label>
              <div className="mt-1">
                <TreeSelect
                  options={locationPickerTree}
                  value={reassignLocId}
                  onChange={setReassignLocId}
                  allowEmpty
                  emptyLabel="Leave where it is"
                  size="sm"
                  style={{ width: '100%' }}
                />
              </div>
              <div style={hint}>
                {destName
                  ? `Recycled stock is transferred into ${destName}.`
                  : 'Stays in its current bin — usually the defect store, which is rarely where usable stock should sit.'}
              </div>
            </div>
          </>)}

          <div className="mb-3">
            <label style={{ fontFamily: xpFont, fontSize: 11 }}>Reason (optional)</label>
            <textarea
              style={{ ...xpInput, width: '100%', height: 50, resize: 'vertical' }}
              value={disposeReason}
              onChange={e => setDisposeReason(e.target.value)}
              placeholder={reassign ? 'Re-warped for coarser cloth...' : 'Unusable, shade off...'}
            />
          </div>
        </ModalWrapper>
        );
      })()}

      {/* ── Row ⋯ menu: Print Label, Change Size, Delete ── */}
      {openId && (() => {
        const b = batches.find(x => x.id === openId);
        if (!b) return null;
        // Every lot is reprintable — openBatchLabel picks the richest card it can
        // rebuild: the carton sticker off the packing order, the greige/beam card
        // off the originating MOCompletion, else the generic lot sticker. The
        // title just names which one the user is about to get.
        const lotMeta = classifyLot(b.batch_number);
        const labelTitle = b.packing_order_id ? "Print this carton's label"
          : lotMeta === STAGE_META.BM ? "Print this warp beam's label"
          : lotMeta === STAGE_META.GRG ? "Print this greige bag's label"
          : 'Print this lot label';
        return (
          <FloatingMenu
            pos={pos}
            items={[
              { key: 'label', label: 'Print Label', icon: 'bi-printer', title: labelTitle, hidden: !canPrintLabel, onClick: () => { close(); openBatchLabel(b); } },
              { key: 'size', label: 'Change Size', icon: 'bi-arrows-angle-expand', hidden: !canChangeSize || b.quality_status === 'DISPOSED', onClick: () => { close(); openSizeChange(b); } },
              { key: 'delete', label: 'Delete', icon: 'bi-trash', danger: true, hidden: !canDelete, onClick: () => { close(); handleDelete(b); } },
            ]}
          />
        );
      })()}

      {/* ── Bag Label Print (greige lots) ── */}
      {labelData && (
        <BagLabelPrintModal
          bags={labelData.bags}
          workOrder={labelData.wo}
          parentMO={labelData.mo}
          seqStart={labelData.seqStart}
          onClose={() => setLabelData(null)}
        />
      )}

      {/* ── Carton Label Print (packed units) ── */}
      {cartonLabel && (
        <PackedUnitLabelPrintModal
          po={cartonLabel.order}
          units={cartonLabel.units}
          companyProfile={companyProfile}
          authFetch={authFetch}
          onPrinted={fetchBatches}
          onClose={() => setCartonLabel(null)}
        />
      )}

      {/* ── Lot Label Print (everything else: split leftovers, GR, dyed, manual) ── */}
      {lotLabels && (
        <LotLabelPrintModal lots={lotLabels} onPrinted={fetchBatches} onClose={() => setLotLabels(null)} />
      )}
    </div>
  );
}
