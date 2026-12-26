'use client';

import React from 'react';
import DeletePanel, { deleteListBox, deleteListRow } from '../shared/DeletePanel';
import { SectionTitle } from '../shared/xpTheme';
import { useLanguage } from '../../context/LanguageContext';
import { API_BASE } from '../shared/apiBase';

interface Usage {
    used_by: { label: string; count: number }[];
    value_count: number;
    item_count: number;
}

/** What deleting an attribute would do: the records that carry its values and so block
 *  it, or what goes with it when nothing does. */
export default function AttributeDeletePanel({ attribute, canDelete, canArchive, onDelete, onArchive, onClose }: {
    attribute: any;
    canDelete: boolean;
    canArchive: boolean;
    onDelete: () => Promise<void>;
    onArchive: () => Promise<void>;
    onClose: () => void;
}) {
    const { t } = useLanguage();
    return (
        <DeletePanel<Usage>
            title={t('attr_delete_title')}
            heading={<strong>{attribute.name}</strong>}
            usageUrl={`${API_BASE}/attributes/${attribute.id}/usage`}
            isBlocked={u => u.used_by.length > 0}
            canDelete={canDelete}
            canArchive={canArchive && !attribute.archived}
            archiveHint={t('attr_archive_hint')}
            onDelete={onDelete}
            onArchive={onArchive}
            onClose={onClose}
            testId="attribute-delete-panel"
        >
            {(usage, blocked) => blocked ? (
                <>
                    <SectionTitle icon="bi-lock">{t('attr_used_by')}</SectionTitle>
                    <div style={deleteListBox}>
                        {usage.used_by.map(u => (
                            <div key={u.label} style={deleteListRow}>
                                <span style={{ textTransform: 'capitalize' }}>{u.label}</span>
                                <strong style={{ marginLeft: 'auto' }}>{u.count}</strong>
                            </div>
                        ))}
                    </div>
                    <p style={{ margin: '0 0 12px' }}>{t('attr_blocked_hint')}</p>
                </>
            ) : canDelete && (
                <p style={{ margin: '0 0 12px' }}>
                    {t('attr_unused')} {t('attr_values')}: {usage.value_count}. {t('attr_items')}: {usage.item_count}.
                </p>
            )}
        </DeletePanel>
    );
}
