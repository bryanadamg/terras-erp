'use client';

import { useState, useEffect } from 'react';
import SettingsView from '../components/settings/SettingsView';
import { useData } from '../context/DataContext';
import { clearMasterCache } from '../context/masterCache';
import { API_BASE } from '../components/shared/apiBase';
import { errorDetail } from '../components/shared/apiError';

export default function SettingsPage() {
    const { fetchData, companyProfile, authFetch } = useData();
    const [appName, setAppName] = useState('Terras ERP');


    useEffect(() => {
        const savedName = localStorage.getItem('app_name'); if (savedName) setAppName(savedName);
    }, []);

    const handleUpdateAppName = (name: string) => {
        setAppName(name);
        localStorage.setItem('app_name', name);
    };

    const handleUpdateCompanyProfile = async (profile: any) => {
        const res = await authFetch(`${API_BASE}/settings/company`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(profile)
        });
        if (!res.ok) throw new Error(await errorDetail(res, 'Failed to update profile'));
        fetchData('settings');
    };

    const handleUploadLogo = async (formData: FormData) => {
        const res = await authFetch(`${API_BASE}/settings/company/logo`, {
            method: 'POST',
            body: formData // No Content-Type header for FormData
        });
        if (!res.ok) throw new Error(await errorDetail(res, 'Failed to upload logo'));
        fetchData('settings');
    };

    return (
            <SettingsView 
                appName={appName} 
                onUpdateAppName={handleUpdateAppName} 
                companyProfile={companyProfile}
                onUpdateCompanyProfile={handleUpdateCompanyProfile}
                onUploadLogo={handleUploadLogo}
                onClearCache={() => { clearMasterCache().then(() => fetchData()); }}
            />
    );
}
