'use client';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import UIColumnsButton from '@bryanadamg/terras-ui/components/ColumnsButton';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useUser } from '../../context/UserContext';
import { API_BASE } from './apiBase';

// terras-ui's Excel-style hide/show columns (moved there from this file) for a
// `<table data-cols="<id>">`; this keeps erp's half — remembering the choice.
// Per user (the `table_cols_<id>` preference) by column key: the header cell's
// `data-col`, else its text, so a header written with t() needs a `data-col`.
// Cached in localStorage so a reload hides them before the first paint instead
// of flashing them until the preference arrives.
export default function ColumnsButton({ table }: { table: string }) {
    const { authFetch } = useData();
    const { t } = useLanguage();
    const [hidden, setHidden] = useState<string[]>([]);
    const prefUrl = `${API_BASE}/preferences/table_cols_${table}`;
    // Per user: a shared shop-floor PC must not show one user's choice to the next.
    const userId = useUser().currentUser?.id;
    const cacheKey = userId ? `table_cols:${userId}:${table}` : null;
    const fromServer = useRef(false);

    const apply = (next: string[]) => {
        setHidden(next);
        if (cacheKey) try { localStorage.setItem(cacheKey, JSON.stringify(next)); } catch { /* storage full/blocked */ }
    };

    // Before paint, so a reload never shows the hidden columns.
    useLayoutEffect(() => {
        if (!cacheKey || fromServer.current) return;
        try {
            const v = JSON.parse(localStorage.getItem(cacheKey) || 'null');
            // eslint-disable-next-line react-hooks/set-state-in-effect
            if (Array.isArray(v)) setHidden(v);
        } catch { /* bad cache entry: the server answer replaces it */ }
    }, [cacheKey]);

    // The server stays the truth (a change made on another PC wins over the cache).
    useEffect(() => {
        if (!cacheKey) return;
        authFetch(prefUrl)
            // 404 = never saved = nothing hidden; any other failure keeps the cache.
            .then((r: Response) => (r.ok ? r.json() : r.status === 404 ? { value: [] } : Promise.reject(r.status)))
            .then((d: any) => {
                fromServer.current = true;
                apply(Array.isArray(d?.value) ? d.value : []);
            })
            .catch(() => {});
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [authFetch, prefUrl, cacheKey]);

    const save = (next: string[]) => {
        apply(next);
        authFetch(prefUrl, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ value: next }),
        }).catch(() => {});
    };

    return (
        <UIColumnsButton
            table={table}
            hidden={hidden}
            onHiddenChange={save}
            icon={<i className="bi bi-layout-three-columns" />}
            hideIcon={<i className="bi bi-eye-slash" />}
            showIcon={<i className="bi bi-eye" />}
            labels={{
                columns: t('columns'),
                hidden: t('columns_hidden'),
                hide: t('hide_column'),
                show: t('show_column'),
                showAll: t('show_all_columns'),
            }}
        />
    );
}
