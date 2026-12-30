'use client';

import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import PurchaseOrderView from '../components/purchasing/PurchaseOrderView';
import { useData } from '../context/DataContext';
import { useToast } from '../components/shared/Toast';
import { useConfirm } from '../context/ConfirmContext';
import { usePurchasableItemSearch } from '../components/shared/useEntitySearch';
import { API_BASE } from '../components/shared/apiBase';
import { errorDetail } from '../components/shared/apiError';

export default function PurchaseOrdersPage() {
    const { items, attributes, purchaseOrders, partners, locations, companyProfile, refreshPurchaseOrders, authFetch, filters: { setPoSearch, setPoStatusFilter } } = useData();
    const { results: itemResults, onSearch: onSearchItems } = usePurchasableItemSearch();
    const { showToast } = useToast();
    const { confirm } = useConfirm();
    const router = useRouter();
    const searchParams = useSearchParams();

    // Deep link to one order (an item's expanded row), same idiom as sales-orders `so`:
    // a status filter left on from before must not hide it.
    useEffect(() => {
        const po = searchParams.get('po');
        if (!po) return;
        setPoStatusFilter('ALL');
        setPoSearch(po);
        router.replace('/purchase-orders');
    }, [searchParams, router, setPoSearch, setPoStatusFilter]);

    const handleCreatePO = async (p: any) => {
        const res = await authFetch(`${API_BASE}/purchase-orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) await refreshPurchaseOrders();
        return res;
    };

    const handleEditPO = async (id: string, p: any) => {
        const res = await authFetch(`${API_BASE}/purchase-orders/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) await refreshPurchaseOrders();
        return res;
    };

    const handleCreateReceipt = async (poId: string, receiptPayload: any, dnFile?: File | null) => {
        const res = await authFetch(`${API_BASE}/purchase-orders/${poId}/receipts`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(receiptPayload),
        });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            showToast(err.detail || 'Failed to record receipt', 'error');
            return;
        }
        // Receipt booked. Attach the delivery-note file in a second step if one was picked.
        if (dnFile) {
            const receipt = await res.json().catch(() => null);
            if (receipt?.id) {
                const fd = new FormData();
                fd.append('file', dnFile);
                const up = await authFetch(`${API_BASE}/purchase-orders/receipts/${receipt.id}/delivery-note`, {
                    method: 'POST',
                    body: fd,
                });
                if (!up.ok) showToast(`Goods received, but not the delivery note: ${await errorDetail(up, 'upload failed')}`, 'error');
            }
        }
        showToast('Goods received into stock', 'success');
        await refreshPurchaseOrders();
    };

    // Close short, cancel (supplier cancelled before delivery) and reopen (undo
    // either — a late delivery turned up) all go through this one confirm + PATCH.
    const PO_ACTIONS = {
        close: { title: 'Close Purchase Order', confirmText: 'Close as Received', variant: 'warning', done: 'PO closed as received',
                 message: 'Mark this PO as RECEIVED even though received quantities are short of what was ordered? You can reopen it if the rest arrives later.' },
        cancel: { title: 'Cancel Purchase Order', confirmText: 'Cancel PO', variant: 'danger', done: 'PO cancelled',
                  message: 'The supplier cancelled this order? Nothing has been received on it, so it is marked cancelled and stops counting as incoming stock.' },
        reopen: { title: 'Reopen Purchase Order', confirmText: 'Reopen', variant: 'primary', done: 'PO reopened',
                  message: 'Reopen this PO so the rest of it can be received? It goes back to Draft or Receiving according to what has arrived.' },
    } as const;
    const handlePOAction = async (id: string, action: keyof typeof PO_ACTIONS) => {
        const a = PO_ACTIONS[action];
        const confirmed = await confirm({ title: a.title, message: a.message, confirmText: a.confirmText, variant: a.variant });
        if (!confirmed) return;
        const res = await authFetch(`${API_BASE}/purchase-orders/${id}/${action}`, { method: 'PATCH' });
        if (res.ok) {
            showToast(a.done, 'success');
            await refreshPurchaseOrders();
        } else {
            const err = await res.json().catch(() => ({}));
            showToast(err.detail || `Failed to ${action} PO`, 'error');
        }
    };

    const handleVoidReceipt = async (receiptId: string) => {
        const confirmed = await confirm({
            title: 'Void Goods Receipt',
            message: 'Take this delivery\'s stock back out and return its quantities to the PO, so it can be received again correctly? This fails if any of the stock has already been used or moved.',
            confirmText: 'Void Receipt',
            variant: 'danger'
        });
        if (!confirmed) return;
        const res = await authFetch(`${API_BASE}/purchase-orders/receipts/${receiptId}`, { method: 'DELETE' });
        if (res.ok) {
            showToast('Receipt voided — receive it again with the right figures', 'success');
            await refreshPurchaseOrders();
        } else {
            const err = await res.json().catch(() => ({}));
            showToast(err.detail || 'Failed to void receipt', 'error');
        }
    };

    const handleDeletePO = async (id: string) => {
        const confirmed = await confirm({
            title: 'Delete Purchase Order',
            message: 'Are you sure you want to delete this purchase order?',
            confirmText: 'Delete',
            variant: 'danger'
        });
        if (!confirmed) return;
        const res = await authFetch(`${API_BASE}/purchase-orders/${id}`, { method: 'DELETE' });
        if (res.ok) await refreshPurchaseOrders();
        else { const e = await res.json().catch(() => ({})); showToast(e.detail || 'Could not delete the purchase order', 'danger'); }
    };

    return (
            <PurchaseOrderView
                items={items}
                itemResults={itemResults}
                onSearchItems={onSearchItems}
                attributes={attributes}
                purchaseOrders={purchaseOrders}
                partners={partners}
                locations={locations}
                onCreatePO={handleCreatePO}
                onEditPO={handleEditPO}
                onCreateReceipt={handleCreateReceipt}
                onPOAction={handlePOAction}
                onVoidReceipt={handleVoidReceipt}
                onDeletePO={handleDeletePO}
                companyProfile={companyProfile}
            />
    );
}
