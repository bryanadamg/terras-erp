'use client';

import { useState, useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import LabDipRequestView from '../components/lab-dips/LabDipRequestView';
import { useData } from '../context/DataContext';
import { useRawMaterialSearch } from '../components/shared/useEntitySearch';
import { useToast } from '../components/shared/Toast';
import { useConfirm } from '../context/ConfirmContext';
import { API_BASE } from '../components/shared/apiBase';
import { errorDetail } from '../components/shared/apiError';

// Yarn (raw material) lab dips. Same view and same endpoints as /lab-dips — the only
// differences are the item scope (Raw Material subtree) and kind=YARN, which puts the
// request on its own LDY-YYYY-##### numbering book server-side.
export default function YarnLabDipsPage() {
    const { partners, attributes, authFetch } = useData();
    const customers = partners.filter((p: any) => p.type === 'CUSTOMER');
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const searchParams = useSearchParams();
    const router = useRouter();
    // Deep-link from Color Library's "From Lab Dip" cell: /lab-dips-yarn?open=<request_id>
    // expands+scrolls to that request. Cleared from the URL once consumed — but LATCHED
    // in state first: the id is a fetch param for the view's server-paginated list (the
    // server ranks it to find its page), so letting it flip back to null when the URL is
    // rewritten would change the query and bounce the list back to page 1.
    const rawOpen = searchParams.get('open');
    const [openRequestId, setOpenRequestId] = useState<string | null>(null);
    useEffect(() => {
        if (!rawOpen) return;
        setOpenRequestId(rawOpen);
        router.replace('/lab-dips-yarn');
    }, [rawOpen]); // eslint-disable-line react-hooks/exhaustive-deps

    // Yarn item picker: raw-material-scoped server-side typeahead.
    const { results: items, onSearch: handleItemSearch } = useRawMaterialSearch();

    // The request list itself is fetched by LabDipRequestView (kind=YARN): it is
    // server-paginated and server-filtered, and the filter state that drives those params
    // lives there. The view also refetches after each mutation below, so these handlers
    // only own the call + the toast.

    const handleCreate = async (payload: any) => {
        // kind is set once at create; it picks the sequence and is immutable afterwards.
        const res = await authFetch(`${API_BASE}/lab-dips`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, kind: 'YARN' }) });
        if (res.ok) showToast('Yarn lab dip request created', 'success');
        else showToast(await errorDetail(res, 'Failed to create yarn lab dip request'), 'danger');
        return res.ok;
    };

    const handleEdit = async (id: string, payload: any) => {
        const res = await authFetch(`${API_BASE}/lab-dips/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (res.ok) showToast('Yarn lab dip request updated', 'success');
        else showToast(await errorDetail(res, 'Failed to update yarn lab dip request'), 'danger');
        return res.ok;
    };

    const handleUpdateStatus = async (id: string, status: string) => {
        const res = await authFetch(`${API_BASE}/lab-dips/${id}/status?status=${status}`, { method: 'PUT' });
        if (!res.ok) showToast(await errorDetail(res, 'Failed to change the status'), 'danger');
    };

    // Photo is a second call — see the FG lab dip page for why.
    const handleUpdateItemStatus = async (reqId: string, itemId: string, status: string, extra?: { set?: string; notes?: string; reason?: string; variant_attribute_value_id?: string; image?: File | null }) => {
        let url = `${API_BASE}/lab-dips/${reqId}/items/${itemId}/status?status=${status}`;
        if (extra?.set) url += `&set_value=${encodeURIComponent(extra.set)}`;
        if (extra?.notes) url += `&notes=${encodeURIComponent(extra.notes)}`;
        if (extra?.reason) url += `&reason=${encodeURIComponent(extra.reason)}`;
        if (extra?.variant_attribute_value_id) url += `&variant_attribute_value_id=${encodeURIComponent(extra.variant_attribute_value_id)}`;
        const res = await authFetch(url, { method: 'PUT' });
        if (res.ok) {
            if (extra?.image) {
                const fd = new FormData();
                fd.append('file', extra.image);
                const up = await authFetch(`${API_BASE}/lab-dips/${reqId}/items/${itemId}/status-image`, { method: 'POST', body: fd });
                if (!up.ok) showToast(await errorDetail(up, 'Status saved, but the photo was not uploaded'), 'danger');
            }
            if (status === 'APPROVED') { showToast('Variant approved · color added to library', 'success'); }
        } else {
            const err = await res.json().catch(() => null);
            showToast(err?.detail || 'Failed to update variant status', 'danger');
        }
        return res.ok;
    };

    const handleDelete = async (id: string) => {
        const ok = await confirm({
            title: 'Delete Yarn Lab Dip Request',
            message: 'Delete this yarn lab dip request? This action cannot be undone.',
            confirmText: 'Delete',
            variant: 'danger',
        });
        if (!ok) return;
        const res = await authFetch(`${API_BASE}/lab-dips/${id}`, { method: 'DELETE' });
        if (res.ok) showToast('Yarn lab dip request deleted', 'success');
        else { const e = await res.json().catch(() => ({})); showToast(e.detail || 'Failed to delete yarn lab dip request', 'danger'); }
    };

    return (
        <LabDipRequestView
            kind="YARN"
            openRequestId={openRequestId}
            customers={customers}
            items={items}
            onSearchItems={handleItemSearch}
            attributes={attributes || []}
            onCreate={handleCreate}
            onEdit={handleEdit}
            onUpdateStatus={handleUpdateStatus}
            onUpdateItemStatus={handleUpdateItemStatus}
            onDelete={handleDelete}
        />
    );
}
