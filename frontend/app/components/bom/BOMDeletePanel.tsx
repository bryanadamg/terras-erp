'use client';

import React, { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import ModalWrapper from '../shared/ModalWrapper';
import { CodeChip, StatusChip, SectionTitle, ModalFooterActions, XPLoading, xpFont } from '../shared/xpTheme';
import { useLanguage } from '../../context/LanguageContext';
import { useData } from '../../context/DataContext';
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
// Same hold as the shared second delete warning: a double-click must not sail through.
const ARM_MS = 800;

const listBox: React.CSSProperties = {
    maxHeight: 160, overflowY: 'auto', margin: '4px 0 12px', padding: '4px 8px',
    border: '1px solid var(--terras-table-line, #d6d3ce)', background: 'var(--terras-table-bg, #fff)',
};
const row: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' };

/**
 * What deleting a BOM would do, before anything happens: the orders that block it
 * (as links), the sub-BOMs that go with it and the ones that stay — with archiving
 * offered beside it, which is the only way out once an order has used the recipe.
 * The server decides all of it (/boms/{id}/usage runs the same plan DELETE does).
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
    const { authFetch } = useData();
    const [usage, setUsage] = useState<Usage | null>(null);
    const [failed, setFailed] = useState(false);
    const [step, setStep] = useState<'ask' | 'hold' | 'sure'>('ask');
    const [busy, setBusy] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    useEffect(() => {
        let live = true;
        authFetch(`${API_BASE}/boms/${bom.id}/usage`)
            .then(async (res: Response) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                if (live) setUsage(data);
            })
            .catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [bom.id, authFetch]);

    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        try { await action(); } finally { setBusy(false); }
    };
    const pressDelete = () => {
        if (step === 'sure') { run(onDelete); return; }
        setStep('hold');
        timer.current = setTimeout(() => setStep('sure'), ARM_MS);
    };

    const blocked = !!usage?.orders.length;
    const archivable = canArchive && bom.active;
    const bomLinks = (codes: string[]) => (
        <div style={listBox}>
            {codes.map(code => (
                <div key={code} style={row}>
                    <button type="button" onClick={() => onShowBom(code)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
                        <CodeChip code={code} />
                    </button>
                </div>
            ))}
        </div>
    );

    return (
        <ModalWrapper
            isOpen
            onClose={onClose}
            title={<><i className="bi bi-trash" style={{ marginRight: 6 }} />{canDelete ? t('bom_delete_title') : t('bom_archive')}</>}
            variant="danger"
            size="md"
            modeless
            footer={
                <ModalFooterActions
                    onCancel={onClose}
                    cancelLabel={t('cancel')}
                    onExtra={archivable && usage && !busy ? () => run(onArchive) : undefined}
                    extraLabel={t('bom_archive')}
                    onSubmit={canDelete ? pressDelete : undefined}
                    submitLabel={step === 'ask' ? t('delete') : t('delete_second_button')}
                    submittingLabel="..."
                    submitting={busy}
                    disabled={!usage || blocked || step === 'hold'}
                    variant="danger"
                />
            }
        >
            <div style={{ fontFamily: xpFont, fontSize: 12 }} data-testid="bom-delete-panel">
                <div style={{ ...row, marginBottom: 10 }}>
                    <CodeChip code={bom.code} />
                    <strong>{bom.item_name || bom.item_code}</strong>
                </div>

                {failed && <p style={{ color: '#a00000' }}>{t('bom_usage_failed')}</p>}
                {!usage && !failed && <XPLoading />}

                {usage && blocked && (
                    <>
                        <SectionTitle icon="bi-lock">{t('bom_used_by_orders')} ({usage.orders.length})</SectionTitle>
                        <div style={listBox}>
                            {usage.orders.map(o => (
                                <div key={`${o.kind}-${o.code}`} style={row}>
                                    <Link href={ORDER_HREF[o.kind](o.code)}><CodeChip code={o.code} /></Link>
                                    <span style={{ marginLeft: 'auto' }}><StatusChip status={o.status} /></span>
                                </div>
                            ))}
                        </div>
                        <p style={{ margin: '0 0 12px' }}>{t('bom_blocked_hint')}</p>
                    </>
                )}

                {usage && !blocked && canDelete && (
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

                {usage && usage.parent_boms.length > 0 && usage.other_active_boms.length === 0 && (
                    <>
                        <SectionTitle icon="bi-exclamation-triangle">{t('bom_component_of')} ({usage.parent_boms.length})</SectionTitle>
                        {bomLinks(usage.parent_boms)}
                        <p style={{ margin: '0 0 12px', color: '#8a5a00' }}>{t('bom_only_recipe_warning')}</p>
                    </>
                )}

                {usage && archivable && <p style={{ margin: 0 }}>{t('bom_archive_hint')}</p>}
                {step !== 'ask' && <p style={{ margin: '10px 0 0', color: '#a00000', fontWeight: 'bold' }}>{t('delete_second_message')}</p>}
            </div>
        </ModalWrapper>
    );
}
