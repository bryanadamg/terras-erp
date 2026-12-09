'use client';

import React, { useState } from 'react';
import { useData } from '../../context/DataContext';
import { useToast } from '../shared/Toast';
import ModalWrapper from '../shared/ModalWrapper';
import { xpFont, xpBtn, XP_BTN } from '../shared/xpTheme';
import { field as xpInputBase, BTN_TONES } from '@bryanadamg/terras-ui/styles';
import { API_BASE } from '../shared/apiBase';

// Void: undo a wrongly entered log (stock movements reversed, the log kept marked
// voided). The server only takes the newest live log of a work order — see newestLiveLogId.
export const VOID_TITLE = 'Void this log — entered wrongly. Its output comes back out of stock and the material goes back, then log the right figure.';

/** Of one work order's logs, the one that can be voided now: the newest not yet voided. */
export const newestLiveLogId = (logs: any[]): string | null => {
    let newest: any = null;
    for (const c of logs) {
        if (!c.voided_at && (!newest || new Date(c.created_at) > new Date(newest.created_at))) newest = c;
    }
    return newest ? String(newest.id) : null;
};

export default function VoidLogDialog({ moId, log, onClose, onVoided }: {
    moId: string;
    log: any;
    onClose: () => void;
    onVoided: (updatedMO: any) => void;
}) {
    const { authFetch } = useData();
    const { showToast } = useToast();
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const qty = parseFloat(log.qty_completed).toFixed(2);

    const submit = async () => {
        if (!reason.trim()) return;
        setBusy(true);
        try {
            const res = await authFetch(`${API_BASE}/manufacturing-orders/${moId}/completions/${log.id}/void`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ reason: reason.trim() }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                throw new Error(err.detail || 'Failed to void the log');
            }
            showToast(`Log of ${qty} voided — its stock is back. Log the correct figure now.`, 'success');
            onVoided(await res.json());
        } catch (err: any) {
            showToast(err.message, 'danger');
        } finally {
            setBusy(false);
        }
    };

    return (
        <ModalWrapper
            isOpen
            onClose={onClose}
            title={<><i className="bi bi-arrow-counterclockwise me-2"></i>Void Log — {qty}{log.output_batch_number ? ` (${log.output_batch_number})` : ''}</>}
            size="sm"
            modeless
            footer={<>
                <button type="button" className={XP_BTN} style={xpBtn()} onClick={onClose}>Cancel</button>
                <button type="button" className={XP_BTN} disabled={!reason.trim() || busy}
                    style={reason.trim() && !busy ? xpBtn({ ...BTN_TONES.danger, padding: '2px 14px' }) : { ...xpBtn(), opacity: 0.5 }}
                    onClick={submit}>
                    {busy ? 'Voiding...' : 'Void Log'}
                </button>
            </>}
        >
            <p style={{ fontFamily: xpFont, fontSize: 12, marginBottom: 8 }}>
                The log stays on record, marked voided. Its output is taken back out of stock and the
                material it used goes back to the lots and bins it came from. Then log the right figure.
            </p>
            <label style={{ fontFamily: xpFont, fontSize: 11, display: 'block', marginBottom: 2 }}>Reason</label>
            <textarea autoFocus rows={3} style={{ ...xpInputBase({ padding: '0 4px', width: '100%', boxSizing: 'border-box' }), resize: 'vertical' }}
                value={reason} onChange={e => setReason(e.target.value)} />
        </ModalWrapper>
    );
}
