'use client';

/**
 * The weigh-scale strip under a kg qty field: Connect, a live readout, and
 * "Use weight" (continuous scales) or a PRINT hint (print-on-key scales).
 * Renders nothing where the browser has no Web Serial (Firefox, Safari), so the
 * form there is unchanged. The qty input itself is never touched or locked.
 */

import React from 'react';
import { useLanguage } from '../../../context/LanguageContext';
import { xpBtn, XP_BTN, CODE_FONT } from '../xpTheme';
import { BTN_TONES } from '@bryanadamg/terras-ui/styles';
import { useScale } from './useScale';

const dot = (color: string, border: string): React.CSSProperties => ({
    display: 'inline-block', width: 9, height: 9, borderRadius: '50%', background: color, border: `1px solid ${border}`,
});

export default function ScaleWeight({ onWeight, variant = 'desktop' }: {
    onWeight: (kg: number) => void;
    variant?: 'desktop' | 'mobile';
}) {
    const { t } = useLanguage();
    const { supported, connected, reading, waiting, continuous, error, connect, capture } = useScale(onWeight);
    if (!supported) return null;

    const mobile = variant === 'mobile';
    const stable = !!reading?.stable;

    const status = !connected
        ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: '#555' }}><span style={dot('#aaa', '#777')} />{t('scale_off')}</span>
        : reading
            ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: '#555' }}>
                <span style={stable ? dot('#2fb344', '#1d7a2d') : dot('#f0b429', '#a87a10')} />
                {t(stable ? 'scale_stable' : 'scale_moving')}
              </span>
            : null;

    const digits = (
        <span style={{
            fontFamily: CODE_FONT, fontWeight: 'bold', fontSize: mobile ? 26 : 20, letterSpacing: 1,
            minWidth: 96, flex: mobile ? 1 : undefined, textAlign: 'right', padding: '0 6px',
            background: '#10241a', color: stable ? '#7dff9c' : '#4e8a5e', border: '2px inset #c0c0c0',
        }}>
            {reading ? reading.weight.toFixed(2) : '--.--'}
        </span>
    );

    const bigBtn: React.CSSProperties = mobile ? { minHeight: 36, fontSize: 12 } : {};
    const connectBtn = (
        <button type="button" className={XP_BTN} onClick={connect}
            style={xpBtn({ ...bigBtn, ...(mobile ? { width: '100%' } : {}) })}>
            <i className="bi bi-usb-plug" aria-hidden="true" style={{ marginRight: 4 }} />{t('scale_connect')}
        </button>
    );
    // Shown until the scale proves to be print-on-key (one frame per PRINT press).
    const useBtn = connected && (continuous || !reading) && (
        <button type="button" className={XP_BTN} onClick={capture} disabled={waiting}
            style={xpBtn({ ...BTN_TONES.success, ...bigBtn, opacity: waiting ? 0.6 : 1 })}>
            {waiting ? t('scale_waiting') : <><i className="bi bi-download" aria-hidden="true" style={{ marginRight: 4 }} />{t('scale_use')}</>}
        </button>
    );

    return (
        <div style={{ border: '1px solid #7f9db9', background: '#fff', padding: '5px 8px', display: 'flex', flexDirection: 'column', gap: 4 }}>
            {!connected ? (
                <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ fontSize: 11, fontWeight: 'bold' }}>{t('scale_title')}</span>
                        {status}
                        {!mobile && <span style={{ marginLeft: 'auto' }}>{connectBtn}</span>}
                    </div>
                    {mobile && connectBtn}
                </>
            ) : mobile ? (
                <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>{digits}<b>kg</b></div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>{status}<span style={{ marginLeft: 'auto' }}>{useBtn}</span></div>
                </>
            ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {digits}<b>kg</b>{status}<span style={{ marginLeft: 'auto' }}>{useBtn}</span>
                </div>
            )}
            {error && <div style={{ fontSize: 10, color: '#900' }}>{t(error)}</div>}
            <div style={{ fontSize: 9, color: '#888' }}>
                {connected && reading && !continuous ? `${t('scale_print_hint')} · ` : ''}{t('scale_kg_hint')}
            </div>
        </div>
    );
}
