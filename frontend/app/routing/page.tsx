'use client';

import RoutingView from '../components/settings/RoutingView';
import { useData } from '../context/DataContext';
import { useConfirm } from '../context/ConfirmContext';
import { useToast } from '../components/shared/Toast';
import { API_BASE } from '../components/shared/apiBase';
import { errorDetail } from '../components/shared/apiError';

export default function RoutingPage() {
    const { workCenters, operations, locations, loading, refreshRouting, authFetch } = useData();
    const { confirm } = useConfirm();
    const { showToast } = useToast();

    const handleCreateWorkCenter = async (p: any) => {
        const res = await authFetch(`${API_BASE}/work-centers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) refreshRouting();
        else showToast(await errorDetail(res, 'Could not create the work center'), 'danger');
        return res.ok;
    };

    const handleUpdateWorkCenter = async (id: string, p: any) => {
        const res = await authFetch(`${API_BASE}/work-centers/${id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) refreshRouting();
        else showToast(await errorDetail(res, 'Could not save the work center'), 'danger');
        return res.ok;
    };

    const handleDeleteWorkCenter = async (id: string) => {
        if (!(await confirm({ title: 'Delete Work Center', message: 'Delete this work center? This action cannot be undone.', confirmText: 'Delete' }))) return;
        const res = await authFetch(`${API_BASE}/work-centers/${id}`, { method: 'DELETE' });
        if (res.ok) refreshRouting();
        else { const e = await res.json().catch(() => ({})); showToast(e.detail || 'Could not delete the work center', 'danger'); }
    };

    const handleCreateOperation = async (p: any) => {
        const res = await authFetch(`${API_BASE}/operations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
        if (res.ok) refreshRouting();
        else showToast(await errorDetail(res, 'Could not create the operation'), 'danger');
        return res.ok;
    };

    const handleDeleteOperation = async (id: string) => {
        if (!(await confirm({ title: 'Delete Operation', message: 'Delete this operation? This action cannot be undone.', confirmText: 'Delete' }))) return;
        const res = await authFetch(`${API_BASE}/operations/${id}`, { method: 'DELETE' });
        if (res.ok) refreshRouting();
        else { const e = await res.json().catch(() => ({})); showToast(e.detail || 'Could not delete the operation', 'danger'); }
    };

    return (
        <RoutingView
            workCenters={workCenters}
            operations={operations}
            locations={locations}
            loading={loading}
            onCreateWorkCenter={handleCreateWorkCenter}
            onUpdateWorkCenter={handleUpdateWorkCenter}
            onDeleteWorkCenter={handleDeleteWorkCenter}
            onCreateOperation={handleCreateOperation}
            onDeleteOperation={handleDeleteOperation}
        />
    );
}
