'use client';

import React from 'react';
import Link from 'next/link';
import DeletePanel, { deleteListBox, deleteListRow } from '../shared/DeletePanel';
import { CodeChip, StatusChip, SectionTitle } from '../shared/xpTheme';
import { useLanguage } from '../../context/LanguageContext';
import { API_BASE } from '../shared/apiBase';

interface Usage {
    orders: { kind: 'MO' | 'PR'; code: string; status: string }[];
    deleted_sub_boms: string[];
    kept_sub_boms: string[];
    parent_boms: string[];
    other_active_boms: string[];
}

const ORDER_HREF = {
    PR: (code: string) => `/production-runs?pr=${encodeURIComponent(code)}`,
    MO: (code: string) => `/manufacturing-orders?mo=${encodeURIComponent(code)}`,
};

/**
 * What deleting a BOM would do: the orders that block it (as links), the sub-BOMs that
 * go with it and the ones that stay. The server decides all of it — /boms/{id}/usage
 * runs the same plan DELETE does.
 */
export default function BOMDeletePanel({ bom, canDelete, canArchive, onDelete, onArchive, onShowBom, onClose }: {
    bom: any;
    canDelete: boolean;
    canArchive: boolean;
    onDelete: () => Promise<void>;
    onArchive: () => Promise<void>;
    onShowBom: (code: string) => void;
    onClose: () => void;
}) {
    const { t } = useLanguage();
    const bomLinks = (codes: string[]) => (
        <div style={deleteListBox}>
            {codes.map(code => (
                <div key={code} style={deleteListRow}>
                    <button type="button" onClick={() => onShowBom(code)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                        <CodeChip code={code} />
                    </button>
                </div>
            ))}
        </div>
    );

    return (
        <DeletePanel<Usage>
            title={t('bom_delete_title')}
            heading={<><CodeChip code={bom.code} /><strong>{bom.item_name || bom.item_code}</strong></>}
            usageUrl={`${API_BASE}/boms/${bom.id}/usage`}
            isBlocked={u => u.orders.length > 0}
            canDelete={canDelete}
            canArchive={canArchive && bom.active}
            archiveHint={t('bom_archive_hint')}
            onDelete={onDelete}
            onArchive={onArchive}
            onClose={onClose}
            testId="bom-delete-panel"
        >
            {(usage, blocked) => (
                <>
                    {blocked && (
                        <>
                            <SectionTitle icon="bi-lock">{t('bom_used_by_orders')} ({usage.orders.length})</SectionTitle>
                            <div style={deleteListBox}>
                                {usage.orders.map(o => (
                                    <div key={`${o.kind}-${o.code}`} style={deleteListRow}>
                                        <Link href={ORDER_HREF[o.kind](o.code)}><CodeChip code={o.code} /></Link>
                                        <span style={{ marginLeft: 'auto' }}><StatusChip status={o.status} /></span>
                                    </div>
                                ))}
                            </div>
                            <p style={{ margin: '0 0 12px' }}>{t('bom_blocked_hint')}</p>
                        </>
                    )}
                    {!blocked && canDelete && (
                        <>
                            {usage.deleted_sub_boms.length > 0 ? (
                                <>
                                    <SectionTitle icon="bi-trash">{t('bom_deleted_with_it')} ({usage.deleted_sub_boms.length})</SectionTitle>
                                    {bomLinks(usage.deleted_sub_boms)}
                                </>
                            ) : <p style={{ margin: '0 0 12px' }}>{t('bom_only_this_deleted')}</p>}
                            {usage.kept_sub_boms.length > 0 && (
                                <>
                                    <SectionTitle icon="bi-shield-check">{t('bom_kept')} ({usage.kept_sub_boms.length})</SectionTitle>
                                    {bomLinks(usage.kept_sub_boms)}
                                </>
                            )}
                        </>
                    )}
                    {usage.parent_boms.length > 0 && usage.other_active_boms.length === 0 && (
                        <>
                            <SectionTitle icon="bi-exclamation-triangle">{t('bom_component_of')} ({usage.parent_boms.length})</SectionTitle>
                            {bomLinks(usage.parent_boms)}
                            <p style={{ margin: '0 0 12px', color: '#8a5a00' }}>{t('bom_only_recipe_warning')}</p>
                        </>
                    )}
                </>
            )}
        </DeletePanel>
    );
}
