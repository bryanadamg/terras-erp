'use client';

import React, { useEffect, useRef, useState } from 'react';
import ModalWrapper from './ModalWrapper';
import { ModalFooterActions, XPLoading, xpFont } from './xpTheme';
import { useLanguage } from '../../context/LanguageContext';
import { useData } from '../../context/DataContext';

// Same hold as the shared second delete warning: a double-click must not sail through.
const ARM_MS = 800;

export const deleteListBox: React.CSSProperties = {
    maxHeight: 160, overflowY: 'auto', margin: '4px 0 12px', padding: '4px 8px',
    border: '1px solid var(--terras-table-line, #d6d3ce)', background: 'var(--terras-table-bg, #fff)',
};
export const deleteListRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' };

/**
 * The delete dialog for a record other records may use: it asks the server what a
 * delete would do before offering one, and offers archiving beside it — the only way
 * out once something has used the record. The caller renders what the usage means.
 */
export default function DeletePanel<U>({
    title, heading, usageUrl, isBlocked, canDelete, canArchive, archiveHint, onDelete, onArchive, onClose, children, testId,
}: {
    title: string;
    heading: React.ReactNode;
    usageUrl: string;
    isBlocked: (usage: U) => boolean;
    canDelete: boolean;
    /** Permission AND the record not being archived already. */
    canArchive: boolean;
    archiveHint: string;
    onDelete: () => Promise<void>;
    onArchive: () => Promise<void>;
    onClose: () => void;
    children: (usage: U, blocked: boolean) => React.ReactNode;
    testId?: string;
}) {
    const { t } = useLanguage();
    const { authFetch } = useData();
    const [usage, setUsage] = useState<U | null>(null);
    const [failed, setFailed] = useState(false);
    const [step, setStep] = useState<'ask' | 'hold' | 'sure'>('ask');
    const [busy, setBusy] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
    useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

    useEffect(() => {
        let live = true;
        authFetch(usageUrl)
            .then(async (res: Response) => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                if (live) setUsage(data);
            })
            .catch(() => { if (live) setFailed(true); });
        return () => { live = false; };
    }, [usageUrl, authFetch]);

    const run = async (action: () => Promise<void>) => {
        setBusy(true);
        try { await action(); } finally { setBusy(false); }
    };
    const pressDelete = () => {
        if (step === 'sure') { run(onDelete); return; }
        setStep('hold');
        timer.current = setTimeout(() => setStep('sure'), ARM_MS);
    };
    const blocked = !!usage && isBlocked(usage);

    return (
        <ModalWrapper
            isOpen
            onClose={onClose}
            title={<><i className={`bi ${canDelete ? 'bi-trash' : 'bi-archive'}`} style={{ marginRight: 6 }} />{canDelete ? title : t('archive')}</>}
            variant="danger"
            size="md"
            modeless
            footer={
                <ModalFooterActions
                    onCancel={onClose}
                    cancelLabel={t('cancel')}
                    onExtra={canArchive && usage && !busy ? () => run(onArchive) : undefined}
                    extraLabel={t('archive')}
                    onSubmit={canDelete ? pressDelete : undefined}
                    submitLabel={step === 'ask' ? t('delete') : t('delete_second_button')}
                    submittingLabel="..."
                    submitting={busy}
                    disabled={!usage || blocked || step === 'hold'}
                    variant="danger"
                />
            }
        >
            <div style={{ fontFamily: xpFont, fontSize: 12 }} data-testid={testId}>
                <div style={{ ...deleteListRow, marginBottom: 10 }}>{heading}</div>
                {failed && <p style={{ color: '#a00000' }}>{t('usage_check_failed')}</p>}
                {!usage && !failed && <XPLoading />}
                {usage && children(usage, blocked)}
                {usage && canArchive && <p style={{ margin: 0 }}>{archiveHint}</p>}
                {step !== 'ask' && <p style={{ margin: '10px 0 0', color: '#a00000', fontWeight: 'bold' }}>{t('delete_second_message')}</p>}
            </div>
        </ModalWrapper>
    );
}
