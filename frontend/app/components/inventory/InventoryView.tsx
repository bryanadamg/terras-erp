import React, { useState, useEffect, useMemo, memo, useRef } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import CodeConfigModal, { CodeConfig, buildCodeWithCounter } from '../shared/CodeConfigModal';
import ModalWrapper from '../shared/ModalWrapper';
import Pager from '../shared/Pager';
import { useToast } from '../shared/Toast';
import { useLanguage } from '../../context/LanguageContext';
import { useTimezone } from '../../context/TimezoneContext';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import { API_BASE } from '../shared/apiBase';
import { XPEmptyState, TableSkeleton, useTableSkeletonMetrics, MenuTriggerButton, FloatingMenu, useFloatingMenu, StatusChip, CodeChip, xpFont, CHIP_RADIUS, xpBtn as xpBtnBase, XP_BTN } from '../shared/xpTheme';
import { ExpandedRowPanel, useSortable, rowStateBg } from '@bryanadamg/terras-ui/components/Table';
import { FormSection } from '@bryanadamg/terras-ui/components/FormSection';
import { FieldLabel } from '@bryanadamg/terras-ui/components/Field';
import { field as xpInputBase, BTN_TONES } from '@bryanadamg/terras-ui/styles';
import { SKEL_PAGE_ROWS } from '@bryanadamg/terras-ui/components/Skeleton';
import { SearchField, ToolbarButton, pageFillStyle } from '../shared/shellTheme';
import ExportExcelButton, { fetchAllRows } from '../shared/ExportExcelButton';
import { bevel as sharedXpBevel, toolbar as sharedXpToolbar } from '@bryanadamg/terras-ui/styles';
import TreeSelect, { buildCategoryTree, buildLocationPickerTree } from '../shared/TreeSelect';
import { Tabs, TabDef } from '../shared/Tabs';
import { lvThead, ExpanderCell, lvThSticky, lvTdRuled, lvZebra, lvSubTable, lvSubTh, lvSubTd, lvSubRow, Dash, ResizableTable } from '../shared/listViewTheme';
import { useRowSelection, RowCheckbox, SelectAllCheckbox, CHECK_COL_W as LV_CHECK_COL_W, EXPANDER_COL_W as LV_EXPANDER_COL_W, SortableTh } from '@bryanadamg/terras-ui/components/Table';
import AuditChanges, { hasAuditChanges } from '../shared/AuditChanges';
import { TintCard } from '../shared/RequestDetailPanel';
import ColumnsButton from '../shared/ColumnsButton';

// XP-style category badge colours derived from category name
function getCategoryTabIcon(name: string): string {
    const l = (name || '').toLowerCase();
    if (l.includes('raw') || l.includes('material')) return 'bi-droplet-half';
    if (l.includes('wip') || l.includes('work in progress')) return 'bi-gear';
    if (l.includes('finish') || l.includes('good') || l.includes('product')) return 'bi-check2-circle';
    if (l.includes('access') || l.includes('hardware')) return 'bi-tools';
    if (l.includes('pack')) return 'bi-box-seam';
    if (l.includes('beam')) return 'bi-diagram-3';
    return 'bi-folder2';
}

function getCategoryXPStyle(category: string): { bg: string; border: string; color: string } {
    const l = (category || '').toLowerCase();
    if (l.includes('raw') || l.includes('material'))   return { bg: '#fff3e0', border: '#b36b00', color: '#4a2c00' };
    if (l.includes('finish') || l.includes('good') || l.includes('product')) return { bg: '#e8f5e9', border: '#2e7d32', color: '#1b4620' };
    if (l.includes('access') || l.includes('hardware')) return { bg: '#fce4ec', border: '#b71c1c', color: '#6b0000' };
    if (l.includes('pack'))  return { bg: '#e8eaf6', border: '#3949ab', color: '#1a237e' };
    if (l.includes('semi'))  return { bg: '#fff8e1', border: '#c77800', color: '#4a3000' };
    return { bg: '#e8e8e8', border: '#6a6a6a', color: '#222222' };
}

// Check, expander, code, name, category, UOM, source sample, type, weight, actions.
const ITEM_COL_SPAN = 10;

// Item event log — the expanded-row panel that replaced the fixed HistoryPane
// sidebar. Same audit feed, read in place under the row it belongs to, so the
// item list expands like every other list in the app.
type ItemHistoryState = { loading: boolean; logs: any[]; error?: boolean };

const ItemEventLogPanel = memo(({ state, userNameById }: { state?: ItemHistoryState; userNameById: Record<string, string> }) => {
    const { formatDateTime: tzDateTime } = useTimezone();
    const [openChanges, setOpenChanges] = useState<string | null>(null);
    const logs = state?.logs ?? [];

    const caption = (
        <div style={{ fontWeight: 'bold', color: '#555', fontSize: 9, textTransform: 'uppercase', letterSpacing: 0.3, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 6 }}>
            <i className="bi bi-journal-text" />
            Event Log
            {!state?.loading && logs.length > 0 && (
                <span style={{ marginLeft: 'auto', fontWeight: 'normal', textTransform: 'none', letterSpacing: 0, color: '#888' }}>
                    {logs.length} event{logs.length === 1 ? '' : 's'}
                </span>
            )}
        </div>
    );

    return (
        <ExpandedRowPanel style={{ padding: '8px 10px', whiteSpace: 'normal' }}>
            {caption}
            {state?.loading ? (
                <div style={{ color: '#888', padding: 6, fontFamily: xpFont, fontSize: 11}}>Loading events…</div>
            ) : state?.error ? (
                <div style={{ color: '#8b0000', padding: 6, fontFamily: xpFont, fontSize: 11}}>Could not load the event log.</div>
            ) : logs.length === 0 ? (
                <div style={{ color: '#888', padding: 6, fontFamily: xpFont, fontSize: 11, fontStyle: 'italic' }}>No events recorded for this item.</div>
            ) : (
                <table style={lvSubTable()}>
                    <thead>
                        <tr>
                            <th style={{ ...lvSubTh(), width: 150 }}>Date / Time</th>
                            <th style={{ ...lvSubTh(), width: 130 }}>Action</th>
                            <th style={{ ...lvSubTh(), width: 140 }}>Performed by</th>
                            <th style={lvSubTh()}>Description</th>
                        </tr>
                    </thead>
                    <tbody>
                        {logs.map((log: any, i: number) => {
                            const open = openChanges === log.id;
                            const hasChanges = hasAuditChanges(log.changes);
                            return (
                                <React.Fragment key={log.id}>
                                    <tr
                                        style={{ ...lvSubRow(i, { zebra: true }), cursor: hasChanges ? 'pointer' : 'default' }}
                                        onClick={() => hasChanges && setOpenChanges(open ? null : log.id)}
                                    >
                                        <td style={{ ...lvSubTd(), whiteSpace: 'nowrap' }}>{tzDateTime(log.timestamp)}</td>
                                        <td style={lvSubTd()}>
                                            <StatusChip status={log.action} title={String(log.action || '').replace(/_/g, ' ')} />
                                        </td>
                                        <td style={lvSubTd()} title={log.user_id || undefined}>
                                            {userNameById[log.user_id] || (log.user_id ? `User ${String(log.user_id).split('-')[0]}` : 'System')}
                                        </td>
                                        <td style={lvSubTd()}>
                                            {log.details || 'System activity'}
                                            {hasChanges && <i className={`bi bi-chevron-${open ? 'up' : 'down'}`} style={{ marginLeft: 6, fontSize: 9, color: '#0058e6'}} />}
                                        </td>
                                    </tr>
                                    {open && hasChanges && (
                                        <tr>
                                            <td colSpan={4} style={{ padding: '4px 8px 6px'}}>
                                                <AuditChanges changes={log.changes} />
                                            </td>
                                        </tr>
                                    )}
                                </React.Fragment>
                            );
                        })}
                    </tbody>
                </table>
            )}
        </ExpandedRowPanel>
    );
});
ItemEventLogPanel.displayName = 'ItemEventLogPanel';

// Memoized Row Component
const InventoryRow = memo(({ item, rowIndex, isEditing, isSelected, isExpanded, onToggleSelect, onToggleExpand, onMenu, historyState, userNameById }: any) => {
    // Selected and being-edited are the two shared row states — same fills as
    // every other list (see rowStateBg). This row used to invert to XP selection
    // blue with white text, which meant re-colouring the code chip, the category
    // chip and every link inside it.
    const rowBg = isSelected ? rowStateBg('selected')
        : isExpanded ? rowStateBg('expanded')
        : isEditing ? rowStateBg('highlighted')
        : lvZebra(rowIndex);

    const tdBase: React.CSSProperties = lvTdRuled();

    const categoryDisplay = item.category_path?.length ? item.category_path.join(' / ') : (item.category || '');
    const catStyle = getCategoryXPStyle(categoryDisplay);

    return (
        <>
        <tr
            style={{ background: rowBg, cursor: 'pointer', ...({ borderBottom: '1px solid #c0bdb5' }) }}
            onClick={() => onToggleExpand(item)}
        >
            <td
                style={{ ...tdBase, width: LV_CHECK_COL_W, textAlign: 'center' }}
                onClick={e => e.stopPropagation()}
            >
                <RowCheckbox checked={isSelected} onChange={() => onToggleSelect(item.id)} label={item.code} />
            </td>
            <ExpanderCell
                expanded={!!isExpanded}
                onToggle={() => onToggleExpand(item)}
                label="event log"
                tdStyle={tdBase}
            />
            <td style={{ ...tdBase, width: '110px' }}>
                <CodeChip code={item.code} />
            </td>
            <td style={{ ...tdBase, fontWeight: 'bold' }}>
                {item.name}
            </td>
            <td style={tdBase}>
                {categoryDisplay ? (
                    <span style={{ borderRadius: CHIP_RADIUS,
                            background: catStyle!.bg,
                            border: `1px solid ${catStyle!.border}`,
                            color: catStyle!.color,
                            padding: '1px 5px',
                            fontSize: '9px',
                            fontFamily: xpFont,
                            fontWeight: 'bold',
                            whiteSpace: 'nowrap',
                        }}>
                            {categoryDisplay}
                        </span>) : null}
            </td>
            <td style={{ ...tdBase, width: '55px' }}>
                <span style={{ color: '#333', fontSize: '9px' }}>{item.uom}</span>
            </td>
            <td style={tdBase}>
                {item.source_sample_code ? (
                    <a
                            href={`/samples?highlight=${item.source_sample_id}`}
                            style={{ color: '#0047c8', fontSize: '9px', fontFamily: xpFont, textDecoration: 'underline', cursor: 'pointer' }}
                            onClick={e => e.stopPropagation()}
                        >
                            ↖ {item.source_sample_code}{item.source_color_name ? ` · ${item.source_color_name}` : ''}
                        </a>) : (
                    <Dash />
                )}
            </td>
            <td style={{ ...tdBase, width: '70px' }}>
                {(() => {
                    const vt = item.variant_type;
                    const status = vt === 'color' ? 'COLOR' : vt === 'combo' ? 'COMBO' : 'NONE';
                    const label = vt === 'color' ? 'Color' : vt === 'combo' ? 'Combo' : 'None';
                    return <StatusChip status={status} label={label} tint />;
                })()}
            </td>
            <td style={tdBase}>
                {item.weight_per_unit != null ? (
                    <span style={{ color: '#333', fontSize: '9px', whiteSpace: 'nowrap' }}>
                            {item.weight_per_unit} {item.weight_unit || ''}
                        </span>) : (
                    <Dash />
                )}
            </td>
            <td
                style={{ ...tdBase, borderRight: 'none', textAlign: 'right' }}
                onClick={e => e.stopPropagation()}
            >
                <div style={{ display: 'flex', gap: '2px', justifyContent: 'flex-end' }}>
                    <MenuTriggerButton onClick={e => onMenu(String(item.id), e)} />
                </div>
            </td>
        </tr>
        {isExpanded && (
            <tr>
                <td colSpan={ITEM_COL_SPAN} style={{ padding: 0 }}>
                    <ItemEventLogPanel state={historyState} userNameById={userNameById} />
                </td>
            </tr>
        )}
        </>
    );
});

InventoryRow.displayName = 'InventoryRow';

// XP bevel button helper
const xpBtn = (extra: React.CSSProperties = {}): React.CSSProperties => xpBtnBase({ background: 'linear-gradient(to bottom, #ffffff, #ece9d8)', height: '22px', display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap', ...extra });

export default function InventoryView({
    items,
    attributes,
    uoms,
    onCreateItem,
    onUpdateItem,
    onDeleteItem,
    onDeleteMultipleItems,
    onCreateCategory,
    onDownloadTemplate,
    onImportItems,
    onRefresh,
    forcedCategory,
    currentPage,
    totalItems,
    pageSize,
    onPageChange,
    searchTerm,
    onSearchChange,
}: any) {
  const { showToast } = useToast();
  const { t } = useLanguage();
  const searchParams = useSearchParams();
  const router = useRouter();

  const { authFetch, categories, locations, loading: dataLoading, filters: { categoryL1, setCategoryL1, categoryL2, setCategoryL2, categoryL3, setCategoryL3, itemSearch, setItemSearch } } = useData();
  const { hasPermission, hasAnyPermission, users, refreshUsers } = useUser();
  const canCreate = hasPermission('item.create');
  const canEdit = hasPermission('item.edit');
  const canDelete = hasPermission('item.delete');
  const canImport = hasPermission('item.import');
  const { openId: openMenuId, pos: menuPos, toggle: toggleMenu, close: closeMenu } = useFloatingMenu();
  // UI State
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  // Import is modeless: the toolbar button opens the OS file picker straight
  // away and the upload starts on pick, so the only UI it owns is the result
  // strip above the table. The old BulkImportModal was a dialog that did
  // nothing but hold a file input and echo the same result.
  // Row expansion carries the item's audit trail, fetched lazily on open and
  // cached per item — the list itself never loads it.
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [itemHistory, setItemHistory] = useState<Record<string, ItemHistoryState>>({});
  const userNameById = useMemo(() => Object.fromEntries(
      (users || []).map((u: any) => [u.id, u.full_name || u.username])
  ), [users]);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<{ status?: string; imported?: number; errors?: string[] } | null>(null);

  // Config State
  const [isConfigOpen, setIsConfigOpen] = useState(false);
  const [codeConfig, setCodeConfig] = useState<CodeConfig>({
      prefix: 'ITM',
      suffix: '',
      separator: '-',
      includeItemCode: false,
      includeVariant: false,
      variantAttributeNames: [],
      includeYear: false,
      includeMonth: false
  });

  // Creation State
  const [newItem, setNewItem] = useState({ code: '', name: '', uom: '', source_sample_id: '', source_color_id: '', source_sample_code: '', source_color_name: '', attribute_ids: [] as string[], variant_type: '' as string, weight_per_unit: '' as string | number, weight_unit: 'g/y', packaging_factor_ids: [] as string[], ends: '' as string | number, lot_tracked: false, is_decoupling_point: false, min_stock_level: '' as string | number, default_source_location_id: '' as string, default_putaway_location_id: '' as string, default_reject_location_id: '' as string });
  const [nameManuallyEdited, setNameManuallyEdited] = useState(false);

  // Beam item creation state
  const [createBeam, setCreateBeam] = useState(false);
  const [beamName, setBeamName] = useState('');
  const [beamUom, setBeamUom] = useState('');
  const [beamEnds, setBeamEnds] = useState('');

  // Editing State
  const [editingItem, setEditingItem] = useState<any>(null);

  const [newCategoryName, setNewCategoryName] = useState('');
  const [showCatInput, setShowCatInput] = useState(false);

  // Tree memos for TreeSelect components
  const catTreeOptions = useMemo(() => buildCategoryTree(categories), [categories]);
  const locPickerTreeOptions = useMemo(() => buildLocationPickerTree(locations || []), [locations]);

  // Quick-filter tabs, one per root category — same pattern as the Work Orders page
  const categoryTabs: TabDef<string>[] = useMemo(() => [
      { key: 'ALL', label: 'All', icon: 'bi-collection' },
      ...categories
          .filter((c: any) => !c.parent_id)
          .map((c: any) => ({ key: c.id, label: c.name, icon: getCategoryTabIcon(c.name) })),
  ], [categories]);

  // Remember the root-category tab for this browser session (same key scheme as
  // hooks/useRememberedTab). It can't use that hook: the filter lives in DataContext
  // and inventory/page.tsx clears it on unmount — so restore it on return instead.
  // Saved only from the user's own picks (rememberCategory), never from an effect
  // watching the filter, so the page's unmount reset can't overwrite it. Restore
  // waits for categories so a stale id can't stick, and its ref resets on cleanup
  // so a StrictMode (next dev) mount→unmount→mount restores again.
  const CATEGORY_TAB_KEY = 'terras_tab:inventory';
  const rememberCategory = (l1: string) => {
    try { sessionStorage.setItem(CATEGORY_TAB_KEY, l1 || 'ALL'); } catch { /* not remembered */ }
  };
  const categoryRestoredRef = useRef(false);
  useEffect(() => {
    if (categoryRestoredRef.current || categories.length === 0) return;
    categoryRestoredRef.current = true;
    try {
      const saved = sessionStorage.getItem(CATEGORY_TAB_KEY);
      if (saved && saved !== 'ALL' && !categoryL1 && categoryTabs.some(t => t.key === saved)) setCategoryL1(saved);
    } catch { /* storage blocked: default tab */ }
    return () => { categoryRestoredRef.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categoryTabs]);

  const handleCategoryTabChange = (key: string) => {
      setCategoryL2(''); setCategoryL3('');
      setCategoryL1(key === 'ALL' ? '' : key);
      rememberCategory(key === 'ALL' ? '' : key);
  };

  // Filter-level category: maps single TreeSelect value back to L1/L2/L3 DataContext state
  const handleCategoryTreeChange = (id: string) => {
    if (!id) { setCategoryL1(''); setCategoryL2(''); setCategoryL3(''); rememberCategory(''); return; }
    const cat = categories.find((c: any) => c.id === id);
    if (!cat) return;
    if (!cat.parent_id) {
      setCategoryL1(id); rememberCategory(id);
    } else {
      const parent = categories.find((c: any) => c.id === cat.parent_id);
      if (!parent?.parent_id) {
        setCategoryL1(cat.parent_id); setCategoryL2(id); rememberCategory(cat.parent_id);
      } else {
        setCategoryL1(parent.parent_id); setCategoryL2(cat.parent_id); setCategoryL3(id); rememberCategory(parent.parent_id);
      }
    }
  };

  // Form-level category state (for create/edit modals)
  const [formCatL1, setFormCatL1] = useState('');
  const [formCatL2, setFormCatL2] = useState('');
  const [formCatL3, setFormCatL3] = useState('');

  const effectiveFormCategoryId: string | null = formCatL3 || formCatL2 || formCatL1 || null;

  // Maps single TreeSelect value back to formCat L1/L2/L3
  const handleFormCategoryChange = (id: string) => {
    if (!id) { setFormCatL1(''); setFormCatL2(''); setFormCatL3(''); return; }
    const cat = categories.find((c: any) => c.id === id);
    if (!cat) return;
    if (!cat.parent_id) {
      setFormCatL1(id); setFormCatL2(''); setFormCatL3('');
    } else {
      const parent = categories.find((c: any) => c.id === cat.parent_id);
      if (!parent?.parent_id) {
        setFormCatL1(cat.parent_id); setFormCatL2(id); setFormCatL3('');
      } else {
        setFormCatL1(parent.parent_id); setFormCatL2(cat.parent_id); setFormCatL3(id);
      }
    }
  };
  const isBeamCategory = !!effectiveFormCategoryId && (categories.find((c: any) => c.id === effectiveFormCategoryId)?.name || '').toLowerCase() === 'beam';

  const isRawMaterialCategory = !!formCatL1 && (categories.find((c: any) => c.id === formCatL1)?.name || '').toLowerCase().includes('raw');

  // Variant Type (Color/Combo) is a finished-goods concept — only surface the
  // selector when the chosen category tree is Finished Goods.
  const isFinishedGoodsCategory = !!formCatL1 && (categories.find((c: any) => c.id === formCatL1)?.name || '').toLowerCase().includes('finished');

  // Initialize form category state when editing an item
  useEffect(() => {
      if (!editingItem) return;
      const cat = categories.find((c: any) => c.id === editingItem.category_id);
      if (!cat) { setFormCatL1(''); setFormCatL2(''); setFormCatL3(''); return; }
      if (cat.level === 1) {
          setFormCatL1(cat.id); setFormCatL2(''); setFormCatL3('');
      } else if (cat.level === 2) {
          setFormCatL1(cat.parent_id || ''); setFormCatL2(cat.id); setFormCatL3('');
      } else {
          const level2 = categories.find((c: any) => c.id === cat.parent_id);
          setFormCatL1(level2?.parent_id || ''); setFormCatL2(cat.parent_id || ''); setFormCatL3(cat.id);
      }
  }, [editingItem?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
      const savedConfig = localStorage.getItem('item_code_config');
      if (savedConfig) {
          try {
              setCodeConfig(JSON.parse(savedConfig));
          } catch (e) {
              console.error("Invalid config in localstorage");
          }
      }
  }, []);

  // Sync beam name when item name changes and beam name hasn't been manually edited
  const [beamNameManuallyEdited, setBeamNameManuallyEdited] = useState(false);
  useEffect(() => {
      if (!beamNameManuallyEdited) setBeamName(newItem.name ? `Beam - ${newItem.name}` : '');
  }, [newItem.name]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
      if (!beamUom) setBeamUom(newItem.uom);
  }, [newItem.uom]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-fill create modal when arriving from SampleRequestView's Create Item button
  useEffect(() => {
      const sourceSampleId = searchParams.get('source_sample_id');
      const sourceColorId = searchParams.get('source_color_id');
      const suggestedCode = searchParams.get('suggested_code');
      const sourceSampleCode = searchParams.get('source_sample_code');
      const sourceColorName = searchParams.get('source_color_name');

      if (sourceSampleId && suggestedCode) {
          const autoCode = suggestItemCode();
          setNewItem(prev => ({
              ...prev,
              code: autoCode,
              name: autoCode,
              source_sample_id: sourceSampleId,
              source_color_id: sourceColorId || '',
              source_sample_code: sourceSampleCode || '',
              source_color_name: sourceColorName || '',
          }));
          setIsCreateOpen(true);
          router.replace('/inventory');
      }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const handleSaveConfig = (newConfig: CodeConfig) => {
      setCodeConfig(newConfig);
      localStorage.setItem('item_code_config', JSON.stringify(newConfig));
      const suggested = suggestItemCode(newConfig);
      setNewItem(prev => ({ ...prev, code: suggested, name: nameManuallyEdited ? prev.name : suggested }));
  };

  const suggestItemCode = (config = codeConfig) => {
      let counter = 1;
      let code = buildCodeWithCounter(config, counter);
      while (items.some((i: any) => i.code === code)) {
          counter++;
          code = buildCodeWithCounter(config, counter);
      }
      return code;
  };

  const openCreateModal = () => {
      if (!newItem.code) {
          const suggested = suggestItemCode();
          setNewItem(prev => ({ ...prev, code: suggested, name: nameManuallyEdited ? prev.name : suggested }));
      }
      setIsCreateOpen(true);
  };

  // --- Item Handlers ---

  const handleSubmitItem = async (e: React.FormEvent) => {
      e.preventDefault();
      const payload: any = { ...newItem };
      delete payload.category;
      payload.category_id = effectiveFormCategoryId;
      if (!payload.source_sample_id) delete payload.source_sample_id;
      if (!payload.source_color_id) delete payload.source_color_id;
      delete payload.source_sample_code;
      delete payload.source_color_name;
      if (payload.weight_per_unit === '' || payload.weight_per_unit === null) { delete payload.weight_per_unit; delete payload.weight_unit; }
      if (payload.ends === '' || payload.ends === null) { delete payload.ends; } else { payload.ends = parseInt(payload.ends); }
      if (payload.min_stock_level === '' || payload.min_stock_level === null || payload.min_stock_level === undefined) { delete payload.min_stock_level; } else { payload.min_stock_level = parseFloat(payload.min_stock_level); }
      if (!payload.default_source_location_id) { delete payload.default_source_location_id; }
      if (!payload.default_putaway_location_id) { delete payload.default_putaway_location_id; }
      if (!payload.default_reject_location_id) { delete payload.default_reject_location_id; }
      if (!payload.variant_type) delete payload.variant_type;

      const res = await onCreateItem(payload);

      if (res && res.status === 400) {
          let baseCode = newItem.code;
          const baseMatch = baseCode.match(/^(.*)-(\d+)$/);
          if (baseMatch) baseCode = baseMatch[1];

          let counter = 1;
          let suggestedCode = `${baseCode}-${counter}`;

          while (items.some((i: any) => i.code === suggestedCode)) {
              counter++;
              suggestedCode = `${baseCode}-${counter}`;
          }

          showToast(`Item Code "${newItem.code}" already exists. Suggesting: ${suggestedCode}`, 'warning');
          setNewItem({ ...newItem, code: suggestedCode });
      } else if (res && res.ok) {
          if (createBeam && isRawMaterialCategory) {
              const wipCategory = categories.find((c: any) => (c.name || '').toLowerCase().includes('wip') || (c.name || '').toLowerCase().includes('work in progress'));
              const beamCategory = categories.find((c: any) => (c.name || '').toLowerCase() === 'beam');
              const beamPayload: any = {
                  code: `BEAM-${newItem.code}`,
                  name: beamName || `Beam - ${newItem.name}`,
                  uom: beamUom || newItem.uom,
                  category_id: beamCategory?.id || wipCategory?.id || effectiveFormCategoryId,
                  attribute_ids: [],
                  ...(beamEnds ? { ends: parseInt(beamEnds) } : {}),
              };
              const beamRes = await onCreateItem(beamPayload);
              if (beamRes && beamRes.ok) {
                  showToast(`Created "${newItem.code}" and "BEAM-${newItem.code}"`, 'success');
              } else {
                  showToast(`Item created but beam item failed — create BEAM-${newItem.code} manually`, 'warning');
              }
          } else {
              showToast('Item created successfully', 'success');
          }
          setNewItem({ code: '', name: '', uom: '', source_sample_id: '', source_color_id: '', source_sample_code: '', source_color_name: '', attribute_ids: [], variant_type: '', weight_per_unit: '', weight_unit: 'g/y', packaging_factor_ids: [], ends: '', lot_tracked: false, is_decoupling_point: false, min_stock_level: '', default_source_location_id: '', default_putaway_location_id: '', default_reject_location_id: '' });
          setFormCatL1(''); setFormCatL2(''); setFormCatL3('');
          setNameManuallyEdited(false);
          setCreateBeam(false); setBeamName(''); setBeamUom(''); setBeamEnds('');
          setIsCreateOpen(false);
      } else {
          showToast('Failed to create item. See console.', 'danger');
          console.error("Create Item Failed", res);
      }
  };

  const handleUpdateItemSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      if (!editingItem) return;

      const payload: any = {
          code: editingItem.code,
          name: editingItem.name,
          uom: editingItem.uom,
          // undefined (omitted) rather than null: the backend now clears on an
          // explicit null, and the category cascade can be empty before
          // categories load — that must not wipe the item's category.
          category_id: effectiveFormCategoryId ?? undefined,
          attribute_ids: editingItem.attribute_ids || [],
          variant_type: editingItem.variant_type || null,
          packaging_factor_ids: editingItem.packaging_factor_ids || [],
          source_sample_id: editingItem.source_sample_id || null,
          source_color_id: editingItem.source_color_id || null,
          weight_per_unit: editingItem.weight_per_unit || null,
          weight_unit: editingItem.weight_per_unit ? (editingItem.weight_unit || 'gsm') : null,
          lot_tracked: !!editingItem.lot_tracked,
          is_decoupling_point: !!editingItem.is_decoupling_point,
          min_stock_level: (editingItem.min_stock_level === '' || editingItem.min_stock_level === null || editingItem.min_stock_level === undefined) ? null : parseFloat(editingItem.min_stock_level),
          default_source_location_id: editingItem.default_source_location_id || null,
          default_putaway_location_id: editingItem.default_putaway_location_id || null,
          default_reject_location_id: editingItem.default_reject_location_id || null,
      };

      onUpdateItem(editingItem.id, payload);
      setEditingItem(null);
  };

  const toggleAttribute = (id: string, isEdit: boolean) => {
      if (isEdit) {
          const current = editingItem.attribute_ids || [];
          if (current.includes(id)) {
              setEditingItem({...editingItem, attribute_ids: current.filter((a:string) => a !== id)});
          } else {
              setEditingItem({...editingItem, attribute_ids: [...current, id]});
          }
      } else {
          const current = newItem.attribute_ids;
          if (current.includes(id)) {
              setNewItem({...newItem, attribute_ids: current.filter(a => a !== id)});
          } else {
              setNewItem({...newItem, attribute_ids: [...current, id]});
          }
      }
  };

  const handleAddCategory = () => {
      if (newCategoryName) {
          onCreateCategory(newCategoryName);
          setNewCategoryName('');
          setShowCatInput(false);
      }
  };

  // Derived
  const activeEditingItem = editingItem ? items.find((i: any) => i.id === editingItem.id) : null;

  const filteredItems = useMemo(() => {
      if (!forcedCategory) return items;
      // When forcedCategory is set, filter by category_path or fallback to category string
      return items.filter((i: any) => {
          if (i.category_path?.length) return i.category_path.includes(forcedCategory);
          return i.category === forcedCategory;
      });
  }, [items, forcedCategory]);

  const sortCols = useMemo(() => ({
      code:     (i: any) => i.code,
      name:     (i: any) => i.name,
      category: (i: any) => i.category,
      weight:   (i: any) => i.weight_per_unit ?? null,
  }), []);
  const { sorted: sortedItems, sort, toggle: toggleSort } = useSortable(filteredItems, sortCols);

  // Skeleton sizing: measure one real row so the placeholders shown on the next
  // load are exactly as tall as the rows that replace them.
  const listBodyRef = useRef<HTMLTableSectionElement>(null);
  const skel = useTableSkeletonMetrics('items', listBodyRef, sortedItems.length > 0);

  // Select-all is page-scoped and ticked rows keep their row object, so the
  // per-page reset this used to need (selection was ids against one page) is gone.
  const sel = useRowSelection<any>(sortedItems, (i: any) => i.id);

  const handleBulkDelete = async () => {
      if (onDeleteMultipleItems) {
          await onDeleteMultipleItems(sel.keys);
          sel.clear();
      }
  };

  const toggleItemRow = (item: any) => {
      const id = String(item.id);
      if (expandedItemId === id) { setExpandedItemId(null); return; }
      setExpandedItemId(id);
      // Names for the "Performed by" column arrive with the users master list,
      // which the items page has no other reason to load.
      if (!users || users.length === 0) refreshUsers();
      const cached = itemHistory[id];
      if (cached && !cached.error) return;
      setItemHistory(prev => ({ ...prev, [id]: { loading: true, logs: [] } }));
      (async () => {
          try {
              const res = await authFetch(`${API_BASE}/audit-logs?entity_type=Item&entity_id=${id}&limit=50`);
              if (!res.ok) throw new Error('failed');
              const data = await res.json();
              setItemHistory(prev => ({ ...prev, [id]: { loading: false, logs: data.items || [] } }));
          } catch {
              setItemHistory(prev => ({ ...prev, [id]: { loading: false, logs: [], error: true } }));
          }
      })();
  };

  const handleImportPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      // Cleared straight away so re-picking the same file still fires `change`.
      e.target.value = '';
      if (!file) return;
      setImportResult(null);
      setImporting(true);
      try {
          const res = await onImportItems?.(file);
          setImportResult(res ?? { status: 'error', errors: ['Import is not available.'] });
          if (res?.imported) onRefresh?.();
      } catch {
          setImportResult({ status: 'error', errors: ['Upload failed.'] });
      } finally {
          setImporting(false);
      }
  };

  const handleEdit = (item: any) => {
      setEditingItem({...item, attribute_ids: item.attribute_ids || [], packaging_factor_ids: (item.packaging_factor_ids || []).map(String)});
  };


  // Variant Type selector (None / Color / Combo) — replaces the old per-item
  // attribute checkbox. 'color' -> SO picker reads the Color Library; 'combo' ->
  // Combo Library (gates BOM). Shared by the create and edit forms.
  const renderVariantTypeSelector = (value: string, onChange: (v: string) => void, keyPrefix: string) => {
      const opts = [
          { val: '', label: 'None', hint: 'No color/combo variant' },
          { val: 'color', label: 'Color', hint: 'Ordered shade picked from Color Library' },
          { val: 'combo', label: 'Combo', hint: 'Woven combo picked from Combo Library' },
      ];
      return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {opts.map(o => (
                  <label
                      key={o.val || 'none'}
                      htmlFor={`${keyPrefix}-vt-${o.val || 'none'}`}
                      style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: xpFont, fontSize: '11px', color: '#000', cursor: 'pointer' }}
                  >
                      <input
                          type="radio"
                          id={`${keyPrefix}-vt-${o.val || 'none'}`}
                          name={`${keyPrefix}-variant-type`}
                          style={{ cursor: 'pointer', margin: 0 }}
                          checked={(value || '') === o.val}
                          onChange={() => onChange(o.val)}
                      />
                      <span><b>{o.label}</b> <span style={{ color: '#888', fontSize: '10px'}}>— {o.hint}</span></span>
                  </label>
              ))}
          </div>
      );
  };

  // ── XP shared inline styles ──────────────────────────────────────────────
  const xpBevel: React.CSSProperties = sharedXpBevel();
  const xpToolbar: React.CSSProperties = sharedXpToolbar();

  const xpInput: React.CSSProperties = xpInputBase({ boxShadow: 'inset 1px 1px 0 rgba(0,0,0,0.1)' });

  const xpSelect: React.CSSProperties = {
      fontFamily: xpFont,
      fontSize: 11,
      border: '1px solid #7f9db9',
      background: '#fff',
      padding: '2px 4px',
  };


  const xpTableHeader: React.CSSProperties = lvThead();

  const xpThCell: React.CSSProperties = lvThSticky();

  const xpStatusBar: React.CSSProperties = {
      background: 'linear-gradient(to bottom, #e8e6df, #d5d3cc)',
      borderTop: '1px solid #b0a898',
      padding: '2px 8px',
      fontFamily: xpFont,
      fontSize: '10px',
      color: '#222222',
      display: 'flex',
      justifyContent: 'space-between',
      alignItems: 'center',
  };

  return (
    <div className="row g-4 fade-in">
      <CodeConfigModal
           isOpen={isConfigOpen}
           onClose={() => setIsConfigOpen(false)}
           type="ITEM"
           onSave={handleSaveConfig}
           initialConfig={codeConfig}
           attributes={attributes}
       />

      {/* Create Modal */}
      <ModalWrapper
          isOpen={isCreateOpen}
          modeless
          onClose={() => { setIsCreateOpen(false); setNameManuallyEdited(false); setFormCatL1(''); setFormCatL2(''); setFormCatL3(''); setCreateBeam(false); setBeamName(''); setBeamUom(''); setBeamNameManuallyEdited(false); }}
          title={<span data-testid="modal-title"><i className="bi bi-box-seam me-2"></i>{t('create')} {forcedCategory ? t('sample_masters') : t('item_inventory')}</span>}
          variant="primary"
          size="md"
          footer={
              <>
                  <button
                      type="button"
                      style={xpBtn()}
                      className={XP_BTN}
                      onClick={() => { setIsCreateOpen(false); setNameManuallyEdited(false); setFormCatL1(''); setFormCatL2(''); setFormCatL3(''); setCreateBeam(false); setBeamName(''); setBeamUom(''); setBeamNameManuallyEdited(false); }}
                  >{t('cancel')}</button>
                  <button
                      data-testid="submit-create-item"
                      type="button"
                      style={xpBtn({ ...BTN_TONES.primary })}
                      className={XP_BTN}
                      onClick={() => (document.getElementById('create-item-form') as HTMLFormElement)?.requestSubmit()}
                  >{createBeam && isRawMaterialCategory ? 'Create 2 Items' : t('create')}</button>
              </>
          }
      >
          <form id="create-item-form" onSubmit={handleSubmitItem} data-testid="create-item-modal">
            <FormSection title="Basic Info">
              <div className="mb-3" style={{ display: 'flex', gap: '12px' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                      <FieldLabel>{t('item_code')}</FieldLabel>
                      <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                          <input data-testid="item-code-input" style={{ ...xpInput, flex: 1, minWidth: 0 }} placeholder="ITM-001" value={newItem.code} onChange={e => {
                              const code = e.target.value;
                              setNewItem(prev => ({ ...prev, code, name: nameManuallyEdited ? prev.name : code }));
                          }} required />
                          <i className="bi bi-gear-fill text-muted" style={{cursor: 'pointer', flexShrink: 0}} onClick={() => setIsConfigOpen(true)} title="Configure Auto-Suggestion"></i>
                      </div>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                      <FieldLabel>{t('item_name')}</FieldLabel>
                      <input data-testid="item-name-input" style={{ ...xpInput, width: '100%' }} placeholder="Product Name" value={newItem.name} onChange={e => {
                          setNameManuallyEdited(true);
                          setNewItem(prev => ({ ...prev, name: e.target.value }));
                      }} required />
                  </div>
              </div>
              <div className="mb-1" style={{ display: 'flex', gap: '12px' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                      <FieldLabel>{t('categories')}</FieldLabel>
                      <TreeSelect
                          options={catTreeOptions}
                          value={effectiveFormCategoryId || ''}
                          onChange={handleFormCategoryChange}
                          allowEmpty
                          emptyLabel="— None —"
                          size="sm"
                          style={{ width: '100%' }}
                      />
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                      <FieldLabel>{t('uom')}</FieldLabel>
                      <select data-testid="uom-select" style={{ ...xpInput, height: 'auto', padding: '2px 4px', width: '100%' }} value={newItem.uom} onChange={e => setNewItem({...newItem, uom: e.target.value, packaging_factor_ids: []})} required>
                          <option value="">Unit...</option>
                          {(uoms || []).map((u: any) => <option key={u.id} value={u.name}>{u.name}</option>)}
                      </select>
                  </div>
              </div>
            </FormSection>

            <FormSection title="Packaging & Weight">
              {/* Packaging Units */}
              <div className="mb-3">
                <div>
                    <FieldLabel hint={!newItem.uom ? undefined : 'Extra units this item can also be counted/received in'}>Packaging Units</FieldLabel>
                    <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                      {(() => {
                        const factors = (uoms || []).flatMap((u: any) => (u.factors || []).filter((f: any) => f.to_uom_name === newItem.uom));
                        if (!newItem.uom) return <span style={{ fontSize: '10px', color: 'var(--terras-win-text-3, #aaa)', fontStyle: 'italic' }}>Select a UoM first</span>;
                        if (factors.length === 0) return <span style={{ fontSize: '10px', color: 'var(--terras-win-text-3, #aaa)', fontStyle: 'italic' }}>No packaging units defined for this UoM</span>;
                        return factors.map((f: any) => {
                          const active = newItem.packaging_factor_ids.includes(String(f.id));
                          return (
                            <div key={f.id} style={{ display: 'grid', gridTemplateColumns: '56px 1fr', alignItems: 'center' }}>
                              <span style={{ fontFamily: xpFont, fontSize: '11px', color: 'var(--terras-win-text, #000)' }}>{f.from_uom_name}</span>
                              <div>
                                <button type="button"
                                  style={{
                                    fontFamily: xpFont, fontSize: '10px',
                                    padding: '0 5px', height: '18px', cursor: 'pointer',
                                    borderRadius: CHIP_RADIUS,
                                    border: '1px solid var(--terras-chip-blue-border)',
                                    background: active ? 'var(--terras-chip-blue-bg)' : 'var(--terras-table-bg, #fff)',
                                    color: 'var(--terras-chip-blue-text)',
                                    fontWeight: active ? 'bold' : 'normal',
                                  }}
                                  onClick={() => setNewItem(prev => ({
                                    ...prev,
                                    packaging_factor_ids: active
                                      ? prev.packaging_factor_ids.filter((id: string) => id !== String(f.id))
                                      : [...prev.packaging_factor_ids, String(f.id)],
                                  }))}
                                >
                                  &times;{parseFloat(f.value)} {newItem.uom}
                                </button>
                              </div>
                            </div>
                          );
                        });
                      })()}
                    </div>
                  </div>
              </div>

              <div className="row g-2 mb-1">
                  <div className="col-5">
                      <FieldLabel>Weight / Unit</FieldLabel>
                      <input
                          style={xpInput}
                          type="number"
                          min="0"
                          step="0.01"
                          placeholder="e.g. 280"
                          value={newItem.weight_per_unit}
                          onChange={e => setNewItem({...newItem, weight_per_unit: e.target.value})}
                      />
                  </div>
                  <div className="col-4">
                      <FieldLabel>Unit</FieldLabel>
                      <select
                          style={{ ...xpInput, height: 'auto', padding: '2px 4px', width: '100%' }}
                          value={newItem.weight_unit}
                          onChange={e => setNewItem({...newItem, weight_unit: e.target.value})}
                      >
                          <option value="gsm">gsm</option>
                          <option value="g/m²">g/m²</option>
                          <option value="oz/yd²">oz/yd²</option>
                          <option value="g/y">g/y</option>
                      </select>
                  </div>
              </div>
            </FormSection>

            <FormSection title="Inventory Settings">
              <div className="mb-1">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                          style={{ cursor: 'pointer' }}
                          type="checkbox"
                          id="new-lot-tracked"
                          checked={newItem.lot_tracked}
                          onChange={e => setNewItem({ ...newItem, lot_tracked: e.target.checked })}
                      />
                      <label
                          style={{ fontFamily: xpFont, fontSize: '11px', fontWeight: 'bold', color: 'var(--terras-win-text, #2b2822)', cursor: 'pointer', margin: 0 }}
                          htmlFor="new-lot-tracked"
                      >Lot tracked</label>
                  </div>
                  <div
                      style={{ fontFamily: xpFont, fontSize: 10, color: 'var(--terras-win-text-3, #938c76)', fontStyle: 'italic', margin: '1px 0 3px 20px' }}
                  >Every receipt, production output and transfer requires a lot number</div>
              </div>

              <div className="mb-1">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                          style={{ cursor: 'pointer' }}
                          type="checkbox"
                          id="new-decoupling-point"
                          checked={newItem.is_decoupling_point}
                          onChange={e => setNewItem({ ...newItem, is_decoupling_point: e.target.checked })}
                      />
                      <label
                          style={{ fontFamily: xpFont, fontSize: '11px', fontWeight: 'bold', color: 'var(--terras-win-text, #2b2822)', cursor: 'pointer', margin: 0 }}
                          htmlFor="new-decoupling-point"
                      >Make-to-stock (decoupling point)</label>
                  </div>
                  <div
                      style={{ fontFamily: xpFont, fontSize: 10, color: 'var(--terras-win-text-3, #938c76)', fontStyle: 'italic', margin: '1px 0 3px 20px' }}
                  >Never auto-planned inside a parent order — demand is pooled and produced on its own standalone order</div>
              </div>

              <div className="mb-3">
                  <FieldLabel hint="Flags low stock when total on-hand drops below this. Blank = default (10).">Reorder point (min stock)</FieldLabel>
                  <input
                      type="number" min="0" step="any"
                      style={{ ...xpInput, height: 'auto', padding: '2px 4px', width: '100%' }}
                      value={newItem.min_stock_level}
                      onChange={e => setNewItem({ ...newItem, min_stock_level: e.target.value })}
                      placeholder="10"
                  />
              </div>

              <div className="mb-1">
                  <FieldLabel hint="Where this item is normally pulled from when staging to production">Default source location</FieldLabel>
                  <TreeSelect
                      options={locPickerTreeOptions}
                      value={newItem.default_source_location_id}
                      onChange={id => setNewItem({ ...newItem, default_source_location_id: id })}
                      allowEmpty
                      emptyLabel="— None —"
                      size="sm"
                      style={{ width: '100%' }}
                  />
              </div>

              <div className="mb-1">
                  <FieldLabel hint="Preferred bin for this item's production output — pre-fills the MO putaway suggestion">Default putaway location</FieldLabel>
                  <TreeSelect
                      options={locPickerTreeOptions}
                      value={newItem.default_putaway_location_id}
                      onChange={id => setNewItem({ ...newItem, default_putaway_location_id: id })}
                      allowEmpty
                      emptyLabel="— None —"
                      size="sm"
                      style={{ width: '100%' }}
                  />
              </div>

              <div className="mb-1">
                  <FieldLabel hint="Defect store for QC-rejected stock of this item — used when the producing work centre has no reject location of its own">Default reject location</FieldLabel>
                  <TreeSelect
                      options={locPickerTreeOptions}
                      value={newItem.default_reject_location_id}
                      onChange={id => setNewItem({ ...newItem, default_reject_location_id: id })}
                      allowEmpty
                      emptyLabel="— None —"
                      size="sm"
                      style={{ width: '100%' }}
                  />
              </div>
            </FormSection>

            {isFinishedGoodsCategory && (
              <FormSection title="Variant Type">
                  {renderVariantTypeSelector(newItem.variant_type, (v) => setNewItem({ ...newItem, variant_type: v }), 'new')}
              </FormSection>
            )}

              {newItem.source_sample_id && (
                  <div className="mb-3">
                      <div style={{ border: '1px solid var(--terras-chip-blue-border)', background: 'var(--terras-chip-blue-bg)', borderRadius: CHIP_RADIUS, padding: '4px 8px', fontFamily: xpFont, fontSize: '11px', color: 'var(--terras-chip-blue-text, #0d2a6e)' }}>
                              ↖ Derived from sample: <strong>{newItem.source_sample_code}{newItem.source_color_name ? ` · ${newItem.source_color_name}` : ''}</strong>
                          </div>
                  </div>
              )}

              {isRawMaterialCategory && (
                  <div className="mb-0">
                      <TintCard title="Also Create Beam Item" style={{ marginTop: 4 }} bodyStyle={{ padding: 8 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: createBeam ? 8 : 0 }}>
                                  <input
                                      type="checkbox"
                                      id="create-beam-check"
                                      checked={createBeam}
                                      onChange={e => { setCreateBeam(e.target.checked); setBeamNameManuallyEdited(false); }}
                                      style={{ cursor: 'pointer' }}
                                  />
                                  <label htmlFor="create-beam-check" style={{ fontFamily: xpFont, fontSize: '11px', color: 'var(--terras-win-text, #000)', cursor: 'pointer', margin: 0 }}>
                                      Create beam item <strong>BEAM-{newItem.code || '...'}</strong>
                                  </label>
                              </div>
                              {createBeam && (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                                      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
                                          <div style={{ flex: 1 }}>
                                              <label style={{ fontFamily: xpFont, fontSize: '10px', color: 'var(--terras-win-text-3, #555)', display: 'block', marginBottom: 2 }}>Beam Name</label>
                                              <input
                                                  style={{ fontFamily: xpFont, fontSize: '11px', border: '1px solid #7f9db9', boxShadow: 'inset 1px 1px 0 rgba(0,0,0,0.15)', padding: '2px 4px', background: 'var(--terras-table-bg, #fff)', color: 'var(--terras-win-text, #000)', width: '100%' }}
                                                  value={beamName}
                                                  onChange={e => { setBeamNameManuallyEdited(true); setBeamName(e.target.value); }}
                                                  placeholder={`Beam - ${newItem.name}`}
                                              />
                                          </div>
                                          <div style={{ width: 80 }}>
                                              <label style={{ fontFamily: xpFont, fontSize: '10px', color: 'var(--terras-win-text-3, #555)', display: 'block', marginBottom: 2 }}>UOM</label>
                                              <select
                                                  style={{ fontFamily: xpFont, fontSize: '11px', border: '1px solid #7f9db9', padding: '2px 4px', background: 'var(--terras-table-bg, #fff)', color: 'var(--terras-win-text, #000)', width: '100%' }}
                                                  value={beamUom}
                                                  onChange={e => setBeamUom(e.target.value)}
                                              >
                                                  <option value="">-- same --</option>
                                                  {(uoms || []).map((u: any) => <option key={u.id} value={u.name}>{u.name}</option>)}
                                              </select>
                                          </div>
                                      </div>
                                      <div style={{ fontFamily: xpFont, fontSize: '9px', color: 'var(--terras-win-text-3, #888)' }}>
                                          Code: BEAM-{newItem.code || '...'} · Category: Beam (WIP) · BOM defined manually in BOM Designer
                                      </div>
                                  </div>
                              )}
                          </TintCard>
                  </div>
              )}
          </form>
      </ModalWrapper>

      {/* LEFT COLUMN: Items List */}
      <div className="col-12 order-2 order-md-1">
        {/* ── Outer shell: XP bevel in classic, Bootstrap card in default ── */}
        <div
          style={{ ...xpBevel, ...pageFillStyle }}
        >
          {/* ── Category quick-filter tabs ── */}
          {!forcedCategory && (
              <Tabs<string> tabs={categoryTabs} activeKey={categoryL1 || 'ALL'} onChange={handleCategoryTabChange} />
          )}

          {/* ── XP Toolbar (search + filter) ── */}
          <div style={{ ...xpToolbar, gap: 8 }}>
              <SearchField value={searchTerm} onChange={onSearchChange} placeholder={`${t('search')} items…`} width={200} />
              {!forcedCategory && (
                <>
                  <span style={{ fontSize: 10, color: '#555', whiteSpace: 'nowrap', fontFamily: xpFont }}>Category:</span>
                  <TreeSelect
                    options={catTreeOptions}
                    value={categoryL3 || categoryL2 || categoryL1}
                    onChange={handleCategoryTreeChange}
                    allowEmpty
                    emptyLabel="All"
                    style={{ width: 200 }}
                  />
                  <button className={XP_BTN} style={xpBtn()} onClick={() => { setCategoryL1(''); setCategoryL2(''); setCategoryL3(''); rememberCategory(''); }}>
                    Clear
                  </button>
                </>
              )}
              {sel.count > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span style={{ fontFamily: xpFont, fontSize: '11px', color: '#333' }}>{sel.count} selected</span>
                  {canDelete && (
                    <>
                      <button
                        className={XP_BTN}
                        style={xpBtn({ ...BTN_TONES.danger })}
                        onClick={handleBulkDelete}
                      >
                        <i className="bi bi-trash"></i> Delete ({sel.count})
                      </button>
                      <button
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#003ea6', textDecoration: 'underline', fontFamily: xpFont, fontSize: '11px', padding: 0 }}
                        onClick={sel.clear}
                      >
                        Clear
                      </button>
                    </>
                  )}
                </div>
              )}
              <div style={{ marginLeft: 'auto', fontFamily: xpFont, fontSize: '10px', color: '#555555' }}>
                {filteredItems.length} item{filteredItems.length !== 1 ? 's' : ''} on page
              </div>
              {/* Every item under the current search/category, not just this page. */}
              <ColumnsButton table="items" />
              <ExportExcelButton grant="item.export" filename="items" columns={[
                  { label: 'Item Code', value: (i: any) => i.code },
                  { label: 'Item Name', value: (i: any) => i.name },
                  { label: 'Category', value: (i: any) => (i.category_path?.length ? i.category_path.join(' / ') : i.category) },
                  { label: 'UOM', value: (i: any) => i.uom },
                  { label: 'Item Type', value: (i: any) => i.variant_type },
                  { label: 'Weight', value: (i: any) => i.weight_per_unit },
                  { label: 'Weight Unit', value: (i: any) => i.weight_unit },
                  { label: 'Source Sample', value: (i: any) => i.source_sample_code },
                  { label: 'Source Colour', value: (i: any) => i.source_color_name },
              ]} fetchRows={async () => {
                  const all = await fetchAllRows(authFetch, `${API_BASE}/items`, {
                      search: itemSearch, category_id: categoryL3 || categoryL2 || categoryL1,
                  });
                  return forcedCategory
                      ? all.filter((i: any) => (i.category_path?.length ? i.category_path.includes(forcedCategory) : i.category === forcedCategory))
                      : all;
              }} />
              {(canCreate || canImport) && (
                <div style={{ display: 'flex', gap: 4 }}>
                  {canImport && (
                      <div style={{ display: 'flex' }}>
                          <ToolbarButton
                              tone="neutral"
                              icon={importing ? 'bi-hourglass-split' : 'bi-upload'}
                              disabled={importing}
                              onClick={() => importInputRef.current?.click()}
                              style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
                          >{importing ? 'Importing…' : 'Import'}</ToolbarButton>
                          <span className="xp-menu-trigger" style={{ display: 'inline-flex', marginLeft: -1 }}>
                              <ToolbarButton
                                  tone="neutral"
                                  icon="bi-caret-down-fill"
                                  title="Import options"
                                  onClick={e => toggleMenu('import', e)}
                                  style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, paddingLeft: 6, paddingRight: 2 }}
                              >{null}</ToolbarButton>
                          </span>
                      </div>
                  )}
                  {canCreate && <ToolbarButton tone="create" icon="bi-plus-lg" testId="create-item-btn" onClick={openCreateModal}>{t('new_item')}</ToolbarButton>}
                </div>
              )}
            </div>

          {/* ── Import result strip (the modeless import's only output) ── */}
          {importResult && (() => {
              const errs = importResult.errors || [];
              const tone = importResult.status === 'success' ? { bg: '#e8f5e9', border: '#2e7d32', fg: '#1b4620', icon: 'bi-check-circle-fill' }
                  : importResult.status === 'partial_success' ? { bg: '#fffbe6', border: '#c77800', fg: '#4a3000', icon: 'bi-exclamation-triangle-fill' }
                  : { bg: '#fdecea', border: '#b71c1c', fg: '#6b0000', icon: 'bi-x-octagon-fill' };
              const headline = importResult.status === 'success'
                  ? `${importResult.imported ?? 0} item${importResult.imported === 1 ? '' : 's'} imported.`
                  : importResult.status === 'partial_success'
                      ? `${importResult.imported ?? 0} imported, ${errs.length} row${errs.length === 1 ? '' : 's'} failed.`
                      : 'Import failed.';
              return (
                  <div style={{
                      background: tone.bg, borderTop: `1px solid ${tone.border}`, borderBottom: `1px solid ${tone.border}`,
                      borderLeft: `4px solid ${tone.border}`, color: tone.fg,
                      padding: '6px 10px', fontFamily: xpFont, fontSize: 11,
                  }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <i className={`bi ${tone.icon}`}></i>
                          <span style={{ fontWeight: 'bold' }}>{headline}</span>
                          <button
                              type="button"
                              title="Dismiss"
                              onClick={() => setImportResult(null)}
                              style={{ marginLeft: 'auto', background: 'none', border: 'none', cursor: 'pointer', color: tone.fg, padding: 0, lineHeight: 1 }}
                          ><i className="bi bi-x-lg"></i></button>
                      </div>
                      {errs.length > 0 && (
                          <ul style={{ margin: '4px 0 0', paddingLeft: 24, maxHeight: 120, overflowY: 'auto' }}>
                              {errs.map((err: string, i: number) => <li key={i}>{err}</li>)}
                          </ul>
                      )}
                  </div>
              );
          })()}

          {/* ── Table ── */}
          <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
            <div>
              <ResizableTable data-cols="items" 
                style={{
                    width: '100%',
                    borderCollapse: 'separate',
                    borderSpacing: 0,
                    fontFamily: xpFont,
                    fontSize: '11px',
                    background: '#ffffff',
                }}
              >
                <thead>
                  <tr
                    style={xpTableHeader}
                  >
                    <th style={{ ...xpThCell, width: LV_CHECK_COL_W, textAlign: 'center' }}>
                        <SelectAllCheckbox allSelected={sel.allPageSelected} someSelected={sel.someSelected} onChange={sel.togglePage} />
                    </th>
                    <th style={{ ...xpThCell, width: LV_EXPANDER_COL_W }}></th>
                    <SortableTh data-col="item_code" sort={sort} colKey="code" onSort={toggleSort} style={{ ...xpThCell, width: '110px' }}>{t('item_code')}</SortableTh>
                    <SortableTh data-col="item_name" sort={sort} colKey="name" onSort={toggleSort} style={{ ...xpThCell }}>{t('item_name')}</SortableTh>
                    <SortableTh data-col="categories" sort={sort} colKey="category" onSort={toggleSort} style={{ ...xpThCell, width: '110px' }}>{t('categories')}</SortableTh>
                    <th data-col="uom" style={{ ...xpThCell, width: '55px' }}>{t('uom')}</th>
                    <th data-col="source_sample" style={{ ...xpThCell, width: '90px' }}>{t('source_sample')}</th>
                    <th data-col="item_type" style={{ ...xpThCell, width: '70px' }}>{t('item_type')}</th>
                    <SortableTh data-col="weight_per_unit" sort={sort} colKey="weight" onSort={toggleSort} style={{ ...xpThCell, width: '90px' }}>{t('weight_per_unit')}</SortableTh>
                    <th data-col="actions" style={{ ...xpThCell, width: '80px', borderRight: 'none' }}>{t('actions')}</th>
                  </tr>
                </thead>
                <tbody ref={listBodyRef}>
                  {sortedItems.map((item: any, idx: number) => (
                    <InventoryRow
                        key={item.id}
                        item={item}
                        rowIndex={idx}
                        isEditing={editingItem?.id === item.id}
                        isSelected={sel.isSelectedKey(item.id)}
                        isExpanded={expandedItemId === String(item.id)}
                        onToggleSelect={sel.toggleKey}
                        onToggleExpand={toggleItemRow}
                        onMenu={toggleMenu}
                        historyState={expandedItemId === String(item.id) ? itemHistory[String(item.id)] : undefined}
                        userNameById={userNameById}
                    />
                  ))}
                  {filteredItems.length === 0 && dataLoading.items && (
                    <TableSkeleton rows={SKEL_PAGE_ROWS} cols={skel.cols ?? ITEM_COL_SPAN} rowHeight={skel.rowHeight} fillHeight={skel.fillHeight} />
                  )}
                  {filteredItems.length === 0 && !dataLoading.items && (
                    <tr>
                      <td
                        colSpan={ITEM_COL_SPAN}
                        style={{ padding: 0, background: '#ffffff' }}
                      >
                        <XPEmptyState message="No items found" icon="bi-box-seam">
                            <button className={XP_BTN} style={{ ...xpBtn(), marginTop: 10 }} onClick={openCreateModal}>
                              <i className="bi bi-plus-lg" style={{ marginRight: 4 }} />{t('create')}
                            </button>
                          </XPEmptyState>
                      </td>
                    </tr>
                  )}
                </tbody>
              </ResizableTable>
            </div>
          </div>

          {/* ── Footer / Pagination ── */}
          <Pager
            page={currentPage}
            total={totalItems}
            pageSize={pageSize}
            onPageChange={onPageChange}
            leftContent={sel.count > 0
                  ? `${sel.count} of ${totalItems} item${totalItems !== 1 ? 's' : ''} selected`
                  : `${totalItems} item${totalItems !== 1 ? 's' : ''} total`}
          />
        </div>
      </div>

      {/* Edit Modal */}
      <ModalWrapper
          isOpen={!!activeEditingItem}
          modeless
          onClose={() => setEditingItem(null)}
          title={<span><i className="bi bi-pencil-square me-2"></i>{t('edit')} Item</span>}
          variant="primary"
          size="md"
          footer={activeEditingItem ? (
              <>
                  <button type="button" className={XP_BTN} style={xpBtn()} onClick={() => setEditingItem(null)}>{t('cancel')}</button>
                  <button
                    type="button"
                    className={XP_BTN}
                    style={xpBtn({ ...BTN_TONES.success, padding: '2px 16px' })}
                    onClick={() => (document.getElementById('edit-item-form') as HTMLFormElement)?.requestSubmit()}
                  >{t('save')}</button>
                </>) : undefined}
      >
          {activeEditingItem && (
                <form id="edit-item-form" onSubmit={handleUpdateItemSubmit}>
                  <FormSection title="Basic Info">
                    <div className="mb-3">
                        <FieldLabel>{t('item_code')}</FieldLabel>
                        <input
                          style={{ ...xpInput, width: '100%', boxSizing: 'border-box' }}
                          value={editingItem.code}
                          onChange={e => setEditingItem({...editingItem, code: e.target.value})}
                          required
                        />
                    </div>
                    <div className="mb-3">
                        <FieldLabel>{t('item_name')}</FieldLabel>
                        <input
                          style={{ ...xpInput, width: '100%', boxSizing: 'border-box' }}
                          value={editingItem.name}
                          onChange={e => setEditingItem({...editingItem, name: e.target.value})}
                          required
                        />
                    </div>
                    <div className="mb-3">
                        <FieldLabel>{t('categories')}</FieldLabel>
                        <TreeSelect
                            options={catTreeOptions}
                            value={effectiveFormCategoryId || ''}
                            onChange={handleFormCategoryChange}
                            allowEmpty
                            emptyLabel="— None —"
                            size="sm"
                            style={{ width: '100%' }}
                        />
                    </div>
                    <div className="mb-1">
                        <FieldLabel>{t('uom')}</FieldLabel>
                        <select
                          style={{ ...xpSelect, width: '100%', boxSizing: 'border-box', height: '22px' }}
                          value={editingItem.uom}
                          onChange={e => setEditingItem({...editingItem, uom: e.target.value, packaging_factor_ids: []})}
                          required
                        >
                            <option value="">Unit...</option>
                            {(uoms || []).map((u: any) => <option key={u.id} value={u.name}>{u.name}</option>)}
                        </select>
                    </div>
                  </FormSection>

                  <FormSection title="Packaging & Weight">
                    {/* Packaging Units */}
                    <div className="mb-3">
                      <div>
                          <FieldLabel>Packaging Units</FieldLabel>
                          <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                            {(() => {
                              const factors = (uoms || []).flatMap((u: any) => (u.factors || []).filter((f: any) => f.to_uom_name === editingItem.uom));
                              if (!editingItem.uom) return <span style={{ fontSize: '10px', color: '#aaa', fontStyle: 'italic' }}>Select a UoM first</span>;
                              if (factors.length === 0) return <span style={{ fontSize: '10px', color: '#aaa', fontStyle: 'italic' }}>No packaging units defined for this UoM</span>;
                              return factors.map((f: any) => {
                                const active = (editingItem.packaging_factor_ids || []).includes(String(f.id));
                                return (
                                  <div key={f.id} style={{ display: 'grid', gridTemplateColumns: '56px 1fr', alignItems: 'center' }}>
                                    <span style={{ fontFamily: xpFont, fontSize: '11px', color: '#000' }}>{f.from_uom_name}</span>
                                    <div>
                                      <button type="button"
                                        style={{
                                          fontFamily: xpFont, fontSize: '10px',
                                          padding: '0 5px', height: '18px', cursor: 'pointer',
                                          borderRadius: 0, border: '1px solid',
                                          borderColor: active ? '#1a3a7a #0a2a5a #0a2a5a #1a3a7a' : '#dfdfdf #808080 #808080 #dfdfdf',
                                          background: active ? 'linear-gradient(to bottom, #316ac5, #1a4a8a)' : 'linear-gradient(to bottom, #ffffff, #d4d0c8)',
                                          color: active ? '#fff' : '#000',
                                        }}
                                        onClick={() => setEditingItem((prev: any) => ({
                                          ...prev,
                                          packaging_factor_ids: active
                                            ? (prev.packaging_factor_ids || []).filter((id: string) => id !== String(f.id))
                                            : [...(prev.packaging_factor_ids || []), String(f.id)],
                                        }))}
                                      >
                                        &times;{parseFloat(f.value)} {editingItem.uom}
                                      </button>
                                    </div>
                                  </div>
                                );
                              });
                            })()}
                          </div>
                        </div>
                    </div>

                    <div className="row g-2 mb-1">
                        <div className="col-6">
                            <FieldLabel>Weight / Unit</FieldLabel>
                            <input
                              style={{ ...xpInput, width: '100%', boxSizing: 'border-box' }}
                              type="number"
                              min="0"
                              step="0.01"
                              placeholder="e.g. 280"
                              value={editingItem.weight_per_unit || ''}
                              onChange={e => setEditingItem({...editingItem, weight_per_unit: e.target.value})}
                            />
                        </div>
                        <div className="col-6">
                            <FieldLabel>Weight Unit</FieldLabel>
                            <select
                              style={{ ...xpSelect, width: '100%', boxSizing: 'border-box', height: '22px' }}
                              value={editingItem.weight_unit || 'gsm'}
                              onChange={e => setEditingItem({...editingItem, weight_unit: e.target.value})}
                            >
                                <option value="gsm">gsm</option>
                                <option value="g/m²">g/m²</option>
                                <option value="oz/yd²">oz/yd²</option>
                                <option value="g/y">g/y</option>
                            </select>
                        </div>
                    </div>
                  </FormSection>

                  <FormSection title="Inventory Settings">
                    <div className="mb-1">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <input
                              style={{ cursor: 'pointer' }}
                              type="checkbox"
                              id="edit-lot-tracked"
                              checked={!!editingItem.lot_tracked}
                              onChange={e => setEditingItem({ ...editingItem, lot_tracked: e.target.checked })}
                            />
                            <label
                              style={{ fontFamily: xpFont, fontSize: '11px', fontWeight: 'bold', color: '#2b2822', cursor: 'pointer', margin: 0 }}
                              htmlFor="edit-lot-tracked"
                            >Lot tracked</label>
                        </div>
                        <div
                          style={{ fontFamily: xpFont, fontSize: 10, color: '#938c76', fontStyle: 'italic', margin: '1px 0 3px 20px' }}
                        >Every receipt, production output and transfer requires a lot number</div>
                    </div>

                    <div className="mb-1">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <input
                              style={{ cursor: 'pointer' }}
                              type="checkbox"
                              id="edit-decoupling-point"
                              checked={!!editingItem.is_decoupling_point}
                              onChange={e => setEditingItem({ ...editingItem, is_decoupling_point: e.target.checked })}
                            />
                            <label
                              style={{ fontFamily: xpFont, fontSize: '11px', fontWeight: 'bold', color: '#2b2822', cursor: 'pointer', margin: 0 }}
                              htmlFor="edit-decoupling-point"
                            >Make-to-stock (decoupling point)</label>
                        </div>
                        <div
                          style={{ fontFamily: xpFont, fontSize: 10, color: '#938c76', fontStyle: 'italic', margin: '1px 0 3px 20px' }}
                        >Never auto-planned inside a parent order — demand is pooled and produced on its own standalone order</div>
                    </div>

                    <div className="mb-3">
                        <FieldLabel hint="Flags low stock when total on-hand drops below this. Blank = default (10).">Reorder point (min stock)</FieldLabel>
                        <input
                          type="number" min="0" step="any"
                          style={{ ...xpSelect, width: '100%', boxSizing: 'border-box', height: '22px' }}
                          value={editingItem.min_stock_level ?? ''}
                          onChange={e => setEditingItem({ ...editingItem, min_stock_level: e.target.value })}
                          placeholder="10"
                        />
                    </div>

                    <div className="mb-1">
                        <FieldLabel hint="Where this item is normally pulled from when staging to production">Default source location</FieldLabel>
                        <TreeSelect
                          options={locPickerTreeOptions}
                          value={editingItem.default_source_location_id ?? ''}
                          onChange={id => setEditingItem({ ...editingItem, default_source_location_id: id || null })}
                          allowEmpty
                          emptyLabel="— None —"
                          size="sm"
                          style={{ width: '100%' }}
                        />
                    </div>

                    <div className="mb-1">
                        <FieldLabel hint="Preferred bin for this item's production output — pre-fills the MO putaway suggestion">Default putaway location</FieldLabel>
                        <TreeSelect
                          options={locPickerTreeOptions}
                          value={editingItem.default_putaway_location_id ?? ''}
                          onChange={id => setEditingItem({ ...editingItem, default_putaway_location_id: id || null })}
                          allowEmpty
                          emptyLabel="— None —"
                          size="sm"
                          style={{ width: '100%' }}
                        />
                    </div>

                    <div className="mb-1">
                        <FieldLabel hint="Defect store for QC-rejected stock of this item — used when the producing work centre has no reject location of its own">Default reject location</FieldLabel>
                        <TreeSelect
                          options={locPickerTreeOptions}
                          value={editingItem.default_reject_location_id ?? ''}
                          onChange={id => setEditingItem({ ...editingItem, default_reject_location_id: id || null })}
                          allowEmpty
                          emptyLabel="— None —"
                          size="sm"
                          style={{ width: '100%' }}
                        />
                    </div>
                  </FormSection>

                  {(isFinishedGoodsCategory || editingItem.variant_type) && (
                    <FormSection title="Variant Type">
                        {renderVariantTypeSelector(editingItem.variant_type || '', (v) => setEditingItem({ ...editingItem, variant_type: v }), 'edit')}
                    </FormSection>
                  )}
                </form>
          )}
      </ModalWrapper>

      <input
          type="file"
          accept=".csv"
          hidden
          ref={importInputRef}
          onChange={handleImportPick}
      />

      {openMenuId === 'import' && (
          <FloatingMenu
              pos={menuPos}
              items={[
                  { key: 'template', label: 'Download Template', icon: 'bi-download', onClick: () => { closeMenu(); onDownloadTemplate?.(); } },
              ]}
          />
      )}

      {openMenuId && openMenuId !== 'import' && (() => {
          const menuItem = sortedItems.find((i: any) => String(i.id) === openMenuId);
          if (!menuItem) return null;
          return (
              <FloatingMenu
                  pos={menuPos}
                  items={[
                      { key: 'edit', label: 'Edit', icon: 'bi-pencil-square', hidden: !canEdit, onClick: () => { closeMenu(); handleEdit(menuItem); } },
                      { key: 'delete', label: 'Delete', icon: 'bi-trash', danger: true, hidden: !canDelete, onClick: () => { closeMenu(); onDeleteItem(menuItem.id); } },
                  ]}
              />
          );
      })()}

    </div>
  );
}
