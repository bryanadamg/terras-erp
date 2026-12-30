'use client';

import BOMView from '../components/bom/BOMView';
import BOMDeletePanel from '../components/bom/BOMDeletePanel';
import { useData } from '../context/DataContext';
import { usePaginatedFetch } from '../context/usePaginatedList';
import { useConfirm } from '../context/ConfirmContext';
import { useUser } from '../context/UserContext';
import { useToast } from '../components/shared/Toast';
import { useLanguage } from '../context/LanguageContext';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, useCallback } from 'react';
import { API_BASE } from '../components/shared/apiBase';
import { errorDetail } from '../components/shared/apiError';

const BOM_PAGE_SIZE = 50;

export default function BOMPage() {
    const { items, attributes, sizes, locations, operations, workCenters, partners, companyProfile, fetchData, authFetch, filters, subscribeLiveEvents } = useData();
    const { confirm } = useConfirm();
    const { showToast } = useToast();
    const { t } = useLanguage();
    const { hasPermission } = useUser();
    const searchParams = useSearchParams();
    const [initialCreateState, setInitialCreateState] = useState<any>(null);

    // Self-managed paginated BOM list (decoupled from DataContext). Page window,
    // fetch, loading flag, the debounced search box and the stale-response race
    // guard all come from the shared hook (context/usePaginatedList.ts).
    const [bomScope, setBomScope] = useState<'root' | 'all' | 'archived'>('root');
    const [deleteTarget, setDeleteTarget] = useState<any>(null);

    const {
        rows: bomList, total: bomTotal, loading: bomLoading,
        page: bomPage, setPage: setBomPage,
        searchInput: bomSearch, setSearch: handleBomSearch,
        refetch: fetchBomList, fetchAll: fetchAllBoms,
    } = usePaginatedFetch<any>({
        endpoint: `${API_BASE}/boms/summary`,
        authFetch,
        pageSize: BOM_PAGE_SIZE,
        // false is dropped from the query string, which matches the endpoint default.
        // Hence `active` as a string: 'false' has to reach the server.
        // Changing scope restarts at page 1 inside the hook — no setBomPage(1) needed.
        params: { root_only: bomScope === 'root', active: bomScope === 'archived' ? 'false' : 'true' },
    });

    // Live refresh: a BOM created/updated/deleted elsewhere (WS BOM_UPDATE) reloads
    // the current page in place. This page owns its own list, so DataContext can't
    // refresh it for us — subscribe and re-pull the same page/search/filter.
    useEffect(() => subscribeLiveEvents(['bom'], () => fetchBomList()), [subscribeLiveEvents, fetchBomList]);

    useEffect(() => {
        if (searchParams.get('action') === 'create_bom') {
            setInitialCreateState({
                item_id: searchParams.get('item_id'),
                attribute_value_ids: searchParams.get('attribute_value_ids'),
            });
        }
        // Deep link to one BOM (an item's expanded row); 'all' because it may be a sub-BOM.
        const bom = searchParams.get('bom');
        if (bom) {
            setBomScope('all');
            handleBomSearch(bom);
        }
    }, [searchParams, handleBomSearch]);

    const handleClearInitialState = () => setInitialCreateState(null);

    // Item search debounce (for the BOM designer item picker — triggers DataContext item reload)
    const setItemSearch = filters.setItemSearch;
    const itemSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const handleItemSearch = useCallback((term: string) => {
        if (itemSearchTimer.current) clearTimeout(itemSearchTimer.current);
        itemSearchTimer.current = setTimeout(() => setItemSearch(term), 350);
    }, [setItemSearch]);
    // On unmount: cancel the pending debounce AND clear the global item search, so a
    // material search typed in the BOM designer picker doesn't leak into other pages
    // (e.g. Inventory opening pre-filtered) — `itemSearch` is app-global in DataContext.
    useEffect(() => () => {
        if (itemSearchTimer.current) clearTimeout(itemSearchTimer.current);
        setItemSearch('');
    }, [setItemSearch]);

    // /bom no longer auto-fetches the paginated items array (BOMView list renders
    // off itemIndex). Pull it on demand for the BOMDesigner picker — first designer
    // open / deep-link create. fetchData dedupes concurrent identical targets.
    const handleEnsureItems = useCallback(() => {
        if (items.length > 0) return;
        fetchData('bom-items');
    }, [items.length, fetchData]);

    // After mutations: refresh BOM list + DataContext (items/attributes may have changed)
    const afterMutation = useCallback(() => {
        fetchBomList();
        fetchData();
    }, [fetchBomList, fetchData]);

    const handleCreateBOM = async (p: any) => {
        const res = await authFetch(`${API_BASE}/boms`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) afterMutation();
        return res;
    };

    const handleCreateItem = async (p: any) => {
        const res = await authFetch(`${API_BASE}/items`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) fetchData();
        // 400 = it exists after all, which the designer handles itself.
        else if (res.status !== 400) showToast(`Item ${p.code}: ${await errorDetail(res, 'could not be created')}`, 'danger');
        return res;
    };

    const handleUpdateItem = async (id: string, p: any) => {
        const res = await authFetch(`${API_BASE}/items/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) fetchData();
        else showToast(`The item's attributes were not updated: ${await errorDetail(res, 'refused')}`, 'danger');
        return res;
    };

    const handleUpdateBOM = async (id: string, p: any) => {
        const res = await authFetch(`${API_BASE}/boms/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) afterMutation();
        return res;
    };

    /** Deletes one BOM; returns why it was refused, or null when it went through. */
    const deleteBOM = async (id: string): Promise<string | null> => {
        const res = await authFetch(`${API_BASE}/boms/${id}`, { method: 'DELETE' });
        if (res.ok) return null;
        const d = await res.json().catch(() => null);
        return typeof d?.detail === 'string' ? d.detail : `Could not delete the BOM (HTTP ${res.status})`;
    };

    const handleDeleteBOM = async (bom: any) => {
        const refused = await deleteBOM(bom.id);
        if (refused) { showToast(refused, 'danger'); return; }
        setDeleteTarget(null);
        showToast(`${bom.code} deleted`, 'success');
        afterMutation();
    };

    const handleSetBOMActive = async (bom: any, active: boolean) => {
        const res = await handleUpdateBOM(bom.id, { active });
        if (!res.ok) {
            const d = await res.json().catch(() => null);
            showToast(typeof d?.detail === 'string' ? d.detail : `Could not update the BOM (HTTP ${res.status})`, 'danger');
            return;
        }
        setDeleteTarget(null);
        showToast(`${bom.code} ${active ? 'restored' : 'archived'}`, 'success');
    };

    /** Resolves to whether the default moved. */
    const handleSetDefaultBOM = async (bom: any): Promise<boolean> => {
        const fill = (key: string) => t(key).replaceAll('{code}', bom.code).replaceAll('{item}', bom.item_name || bom.item_code);
        if (!await confirm({ title: t('bom_set_default'), message: fill('bom_set_default_confirm'), confirmText: t('bom_set_default'), variant: 'primary' })) return false;
        const res = await authFetch(`${API_BASE}/boms/${bom.id}/set-default`, { method: 'POST' });
        if (!res.ok) {
            const d = await res.json().catch(() => null);
            showToast(typeof d?.detail === 'string' ? d.detail : `Could not update the BOM (HTTP ${res.status})`, 'danger');
            return false;
        }
        showToast(fill('bom_set_default_done'), 'success');
        afterMutation();
        return true;
    };

    const handleUploadBOMPhoto = async (bomId: string, file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const res = await authFetch(`${API_BASE}/boms/${bomId}/sample-photo`, { method: 'POST', body: formData });
        if (res.ok) afterMutation();
        else showToast(`BOM saved, but not its photo: ${await errorDetail(res, 'upload failed')}`, 'danger');
    };

    const handleUploadBOMDesign = async (bomId: string, file: File) => {
        const formData = new FormData();
        formData.append('file', file);
        const res = await authFetch(`${API_BASE}/boms/${bomId}/design-file`, { method: 'POST', body: formData });
        if (res.ok) afterMutation();
        else showToast(`BOM saved, but not its design file: ${await errorDetail(res, 'upload failed')}`, 'danger');
    };

    const handleFetchBOMTree = async (id: string) => {
        const res = await authFetch(`${API_BASE}/boms/${id}/tree`);
        if (!res.ok) return null;
        return res.json();
    };

    const handleDeleteMultipleBOMs = async (ids: string[]) => {
        const confirmed = await confirm({
            title: 'Delete BOMs',
            message: `Delete ${ids.length} BOM(s)? This action cannot be undone.`,
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!confirmed) return;
        const refused = (await Promise.all(ids.map(deleteBOM))).filter((r): r is string => !!r);
        if (refused.length) {
            showToast(`${refused.length} of ${ids.length} BOM(s) not deleted. ${refused[0]}`, 'danger');
        } else {
            showToast(`${ids.length} BOM(s) deleted`, 'success');
        }
        afterMutation();
    };

    return (
        <>
        <BOMView
            fetchAllBoms={fetchAllBoms}
            items={items}
            attributes={attributes}
            sizes={sizes}
            boms={bomList}
            bomPage={bomPage}
            bomTotal={bomTotal}
            bomPageSize={BOM_PAGE_SIZE}
            bomSearch={bomSearch}
            onBomSearch={handleBomSearch}
            setBomPage={setBomPage}
            bomScope={bomScope}
            setBomScope={setBomScope}
            bomLoading={bomLoading}
            operations={operations}
            workCenters={workCenters}
            partners={partners}
            onCreateBOM={handleCreateBOM}
            onUpdateBOM={handleUpdateBOM}
            onFetchBOMTree={handleFetchBOMTree}
            onUploadBOMPhoto={handleUploadBOMPhoto}
            onUploadBOMDesign={handleUploadBOMDesign}
            onDeleteBOM={setDeleteTarget}
            onRestoreBOM={(bom: any) => handleSetBOMActive(bom, true)}
            onSetDefaultBOM={handleSetDefaultBOM}
            onDeleteMultipleBOMs={handleDeleteMultipleBOMs}
            onSearchItem={handleItemSearch}
            onCreateItem={handleCreateItem}
            onUpdateItem={handleUpdateItem}
            locations={locations || []}
            companyProfile={companyProfile}
            initialCreateState={initialCreateState}
            onClearInitialState={handleClearInitialState}
            onEnsureItems={handleEnsureItems}
        />
        {deleteTarget && (
            <BOMDeletePanel
                key={deleteTarget.id}
                bom={deleteTarget}
                canDelete={hasPermission('bom.delete')}
                canArchive={hasPermission('bom.edit')}
                onDelete={() => handleDeleteBOM(deleteTarget)}
                onArchive={() => handleSetBOMActive(deleteTarget, false)}
                onShowBom={code => { setDeleteTarget(null); setBomScope('all'); handleBomSearch(code); }}
                onClose={() => setDeleteTarget(null)}
            />
        )}
        </>
    );
}
