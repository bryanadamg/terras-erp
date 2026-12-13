'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { Html5QrcodeScanner } from 'html5-qrcode';
import { StatusChip } from '../shared/xpTheme';
import { field as xpInputBase } from '@bryanadamg/terras-ui/styles';
import { ScreenHeader } from './MobileShell';
import { Button } from '@bryanadamg/terras-ui/components/Button';
import { Callout } from '@bryanadamg/terras-ui/components/MasterDetail';
import { EmptyState } from '@bryanadamg/terras-ui/components/EmptyState';
import { MobileCaption, MobileList, MobileRow } from '@bryanadamg/terras-ui/components/MobileList';
import { LotChips } from '../shared/LotChips';
import { API_BASE } from '../shared/apiBase';
import { useScannerFocus } from '@bryanadamg/terras-ui/scanner';

const xpInput: React.CSSProperties = xpInputBase({ fontSize: 13, height: 'auto', padding: '6px 8px', width: '100%', boxSizing: 'border-box' });

// Heading for a second group INSIDE a card — a card's own heading is its
// caption; this is the tier below it.
const subLabel: React.CSSProperties = {
    fontSize: 11, fontWeight: 'bold', textTransform: 'uppercase',
    letterSpacing: 0.5, color: 'var(--terras-mobile-text-2)', borderBottom: '1px solid var(--terras-mobile-row-rule)',
    paddingBottom: 3, marginBottom: 6, marginTop: 12,
};

const MOVE_TO_KEY = 'pickScan.moveTo';

const num = (v: any) => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };

function playBeep(ok = true) {
    try {
        const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
        const osc = ctx.createOscillator();
        // A rejected scan must not sound like an accepted one — the picker is
        // watching the carton, not the screen.
        osc.frequency.value = ok ? 880 : 220;
        osc.connect(ctx.destination);
        osc.start();
        setTimeout(() => { osc.stop(); ctx.close(); }, ok ? 120 : 260);
    } catch { /* no audio on this device */ }
}

/**
 * Mobile pick scanner — the floor half of a pick list.
 *
 * Separate from both the WO ScannerView (built around BOM material rows) and
 * PackingScanView (built around a qty form): the picker's loop is scan-scan-scan
 * with no data entry, so the camera comes straight back after every carton
 * instead of staying down for a form.
 *
 * All the rules live server-side in POST /pick-lists/{id}/scan — already on
 * another list, wrong quality, not on this SO, not a carton. This screen renders
 * the server's own `detail` string rather than re-deciding any of it, so the
 * floor and the API can never disagree about why a box was refused.
 */
export default function PickScanView({ authFetch, initialCode, onClose }: { authFetch: (url: string, options?: any) => Promise<Response>; initialCode?: string; onClose: () => void }) {
    const [pl, setPl] = useState<any | null>(null);
    const [unit, setUnit] = useState<any | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [flash, setFlash] = useState<string | null>(null);
    const [manualCode, setManualCode] = useState('');
    // USB scanner path: keep the code box focused (it unmounts while a lone
    // carton is shown, so autoFocus re-takes focus when it comes back).
    const codeRef = useRef<HTMLInputElement | null>(null);
    useScannerFocus(codeRef);
    const [busy, setBusy] = useState(false);
    const scannerRef = useRef<Html5QrcodeScanner | null>(null);
    const scanLockRef = useRef(false);
    // Latest pick list, readable from the scan callback without re-registering
    // the camera on every state change (which would tear the stream down between
    // cartons and make the loop unusable).
    const plRef = useRef<any | null>(null);
    useEffect(() => { plRef.current = pl; }, [pl]);

    // Where scanned cartons are taken (e.g. the loading deck); empty = they stay
    // put. Remembered on this device — a picker walks to the same deck all shift.
    const [locations, setLocations] = useState<any[]>([]);
    const [moveTo, setMoveTo] = useState(() => (typeof window !== 'undefined' && localStorage.getItem(MOVE_TO_KEY)) || '');
    const moveToRef = useRef(moveTo);
    useEffect(() => {
        moveToRef.current = moveTo;
        if (moveTo) localStorage.setItem(MOVE_TO_KEY, moveTo); else localStorage.removeItem(MOVE_TO_KEY);
    }, [moveTo]);
    useEffect(() => {
        authFetch(`${API_BASE}/locations`).then(r => (r.ok ? r.json() : [])).then(rows => {
            setLocations([...rows].sort((a: any, b: any) => String(a.full_path || a.name).localeCompare(String(b.full_path || b.name))));
        }).catch(() => {});
    }, [authFetch]);

    const scanCarton = useCallback(async (code: string, target: any) => {
        setBusy(true);
        try {
            const res = await authFetch(`${API_BASE}/pick-lists/${target.id}/scan`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code, target_location_id: moveToRef.current || null }),
            });
            if (res.ok) {
                const fresh = await res.json();
                setPl(fresh);
                setError(null);
                setFlash(code.toUpperCase());
                playBeep(true);
            } else {
                const e = await res.json().catch(() => ({}));
                setFlash(null);
                setError(e.detail || `Could not pick ${code}.`);
                playBeep(false);
            }
        } finally { setBusy(false); }
    }, [authFetch]);

    const resolveCode = useCallback(async (raw: string) => {
        const code = raw.trim();
        if (!code) return;
        const upper = code.toUpperCase();
        const open = plRef.current;

        // A carton scanned with a list open is a pick. The same code with no list
        // open is a question — "what is this box?" — so it reports instead.
        if (upper.startsWith('PU-')) {
            if (open) { await scanCarton(code, open); return; }
            const res = await authFetch(`${API_BASE}/packing/packed-units/resolve?code=${encodeURIComponent(code)}`);
            if (res.ok) { setUnit(await res.json()); setError(null); playBeep(true); }
            else { const e = await res.json().catch(() => ({})); setError(e.detail || `Carton "${code}" not found.`); playBeep(false); }
            return;
        }

        // PK- is the legacy prefix these rows carried when the table was
        // packing_orders; the codes still exist on old lists, so accept both.
        if (upper.startsWith('PL-') || upper.startsWith('PK-')) {
            const res = await authFetch(`${API_BASE}/pick-lists/resolve?code=${encodeURIComponent(code)}`);
            if (!res.ok) {
                const e = await res.json().catch(() => ({}));
                setError(e.detail || `Pick list "${code}" not found.`);
                playBeep(false);
                return;
            }
            const found = await res.json();
            if (found.status === 'DISPATCHED' || found.status === 'CANCELLED') {
                setError(`Pick list ${found.code} is ${found.status}.`);
                playBeep(false);
                return;
            }
            setPl(found);
            setUnit(null);
            setError(null);
            setFlash(null);
            playBeep(true);
            return;
        }

        if (upper.startsWith('PCK-')) {
            setError('That is a packing order — tap Back, then scan it again to open Packing.');
            playBeep(false);
            return;
        }
        setError('Not a pick QR code. Expected PL- (pick list) or PU- (carton).');
        playBeep(false);
    }, [authFetch, scanCarton]);

    // Opened from the shared scanner: that screen already decoded the label, so
    // act on it here instead of making the floor scan the same box twice.
    const seededRef = useRef(false);
    useEffect(() => {
        if (!initialCode || seededRef.current) return;
        seededRef.current = true;
        resolveCode(initialCode);
    }, [initialCode, resolveCode]);

    // Camera runs whenever a carton report is not on screen. Unlike the packing
    // scanner it stays up while a pick list is open — that is the scan loop.
    useEffect(() => {
        if (unit) return;
        const timer = setTimeout(() => {
            const qrbox = (vw: number, vh: number) => {
                const size = Math.floor(Math.min(vw, vh) * 0.7);
                return { width: size, height: size };
            };
            const scanner = new Html5QrcodeScanner('pick-reader', {
                fps: 10,
                qrbox,
                useBarCodeDetectorIfSupported: true,
                showTorchButtonIfSupported: true,
                videoConstraints: {
                    facingMode: { ideal: 'environment' },
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                    focusMode: 'continuous',
                    advanced: [{ focusMode: 'continuous' } as any],
                } as MediaTrackConstraints,
            }, false);
            scannerRef.current = scanner;
            scanLockRef.current = false;
            scanner.render(
                (decodedText: string) => {
                    // Without the lock the decoder fires the same frame several
                    // times and the same carton posts two or three scans.
                    if (scanLockRef.current) return;
                    scanLockRef.current = true;
                    resolveCode(decodedText).finally(() => {
                        // 900ms is roughly how long it takes to move the phone off
                        // one label and onto the next — short enough not to be felt,
                        // long enough that the old label cannot re-trigger.
                        setTimeout(() => { scanLockRef.current = false; }, 900);
                    });
                },
                () => {}
            );
        }, 100);
        return () => {
            clearTimeout(timer);
            scannerRef.current?.clear().catch(() => {});
        };
    }, [unit, resolveCode]);

    const lines: any[] = pl?.lines || [];
    const cartons = useMemo(() => lines.filter((l: any) => l.batch_id), [lines]);
    const pending = useMemo(() => cartons.filter((l: any) => !l.picked_at), [cartons]);
    const picked = useMemo(
        () => cartons.filter((l: any) => l.picked_at).sort((a, b) => String(b.picked_at).localeCompare(String(a.picked_at))),
        [cartons],
    );
    const pct = cartons.length ? Math.round(picked.length / cartons.length * 100) : 0;
    const done = cartons.length > 0 && pending.length === 0;

    const reset = () => { setPl(null); setUnit(null); setError(null); setFlash(null); setManualCode(''); };

    return (
        <div className="terras-touch" style={{ background: 'var(--terras-mobile-ground, #f2f5fb)', minHeight: 'var(--app-vh)', padding: 10 }}>
            <ScreenHeader title="Pick Scanner" onBack={onClose} />

            {error && (
                <Callout tone="red" style={{ marginBottom: 10 }}><b>{error}</b></Callout>
            )}
            {!error && flash && (
                <Callout tone="green" style={{ marginBottom: 10 }}><b>Picked {flash}</b></Callout>
            )}

            {pl && (
                <>
                <MobileCaption right={<StatusChip status={pl.status} />}>
                    <i className="bi bi-list-check" aria-hidden="true" /> {pl.code}
                </MobileCaption>
                <MobileList style={{ padding: 12 }}>
                    <div style={{ fontSize: 13, color: 'var(--terras-mobile-text)' }}>
                        {pl.sales_order_code || '—'} · {pl.customer_name || '—'}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 }}>
                        <div style={{ flex: 1, height: 14, background: 'var(--terras-mobile-row-rule)', border: '1px solid var(--terras-mobile-card-border)' }}>
                            <div style={{ width: `${pct}%`, height: '100%', background: done ? '#4caf50' : '#5b8dd6' }} />
                        </div>
                        <span style={{ fontSize: 13, fontWeight: 'bold', whiteSpace: 'nowrap' }}>
                            {picked.length} / {cartons.length}
                        </span>
                    </div>
                    {done && (
                        <Callout tone="green" style={{ marginTop: 8 }}>
                            All cartons scanned. Hand to QC — dispatch and the Surat Jalan are done on the desktop.
                        </Callout>
                    )}
                    <div style={{ ...subLabel, marginTop: 10 }}>Move scanned cartons to</div>
                    <select className="terras-field" style={xpInput} value={moveTo} onChange={e => setMoveTo(e.target.value)}>
                        <option value="">— leave where they are —</option>
                        {/* A remembered location that no longer exists is shown, not silently dropped. */}
                        {moveTo && locations.length > 0 && !locations.some(l => String(l.id) === moveTo) && (
                            <option value={moveTo}>(unknown location)</option>
                        )}
                        {locations.map((l: any) => (
                            <option key={l.id} value={l.id}>{l.full_path || l.name} ({l.code})</option>
                        ))}
                    </select>
                    <Button size="touch" icon={<i className="bi bi-x-lg" aria-hidden="true" />} onClick={reset} style={{ marginTop: 10 }}>Close list</Button>
                </MobileList>
                </>
            )}

            {unit ? (
                <>
                <MobileCaption><i className="bi bi-box2-fill" aria-hidden="true" /> {`Carton ${unit.batch_number}`}</MobileCaption>
                <MobileList style={{ padding: 12 }}>
                    <Row label="Item" value={`${unit.item_name || ''} (${unit.item_code || ''})`} />
                    {/* What is actually in the box: shade/combo off the carton's stock
                        key, size stamped on it at packing. The whole point of the
                        report is telling two same-item cartons apart. */}
                    <div style={{ margin: '2px 0 6px' }}><LotChips batch={unit} /></div>
                    <Row label="Carton no." value={String(unit.package_no ?? '—')} />
                    <Row label="Qty in stock" value={num(unit.qty).toLocaleString()} />
                    <Row label="Location" value={unit.location_name || '—'} />
                    <Row label="Packing order" value={unit.packing_order_code || '—'} />
                    <Row label="Quality" value={unit.quality_status} />
                    <div style={{ fontSize: 12, color: 'var(--terras-mobile-text-3)', marginTop: 8 }}>
                        Scan a pick list first to pick this carton onto an order.
                    </div>
                    <Button size="touch" icon={<i className="bi bi-upc-scan" aria-hidden="true" />} onClick={reset} style={{ marginTop: 10 }}>Scan another</Button>
                </MobileList>
                </>
            ) : (
                <>
                    <MobileCaption><i className="bi bi-camera-fill" aria-hidden="true" /> {pl ? 'Scan cartons' : 'Scan'}</MobileCaption>
                    <MobileList style={{ padding: 12, opacity: busy ? 0.6 : 1 }}>
                        <div id="pick-reader" style={{ width: '100%' }} />
                    </MobileList>
                    <MobileCaption><i className="bi bi-keyboard-fill" aria-hidden="true" /> Or type a code</MobileCaption>
                    <MobileList style={{ padding: 12 }}>
                        {/* Also the USB-wedge path: a keyboard-emulating scanner types
                            the code here and submits with Enter. */}
                        <input
                            ref={codeRef}
                            autoFocus className="terras-field" style={xpInput}
                            placeholder={pl ? 'PU-20260802-0001' : 'PL-00001 or PU-20260802-0001'}
                            value={manualCode}
                            onChange={e => setManualCode(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Enter') { resolveCode(manualCode); setManualCode(''); } }}
                        />
                        <Button
                            tone="primary"
                            size="touch"
                            icon={<i className="bi bi-arrow-return-left" aria-hidden="true" />}
                            onClick={() => { resolveCode(manualCode); setManualCode(''); }}
                            style={{ marginTop: 8 }}
                        >
                            {pl ? 'Pick' : 'Open'}
                        </Button>
                    </MobileList>
                </>
            )}

            {pl && cartons.length > 0 && (
                <>
                    <MobileCaption right={<span>{picked.length}/{cartons.length} scanned</span>}>
                        <i className="bi bi-box-seam" aria-hidden="true" /> {`Pending (${pending.length})`}
                    </MobileCaption>
                    {pending.length === 0
                        ? <EmptyState message="Nothing left to scan." />
                        : (
                            <MobileList>
                                {pending.map((l: any) => (
                                    <CartonRow key={l.id} line={l} />
                                ))}
                            </MobileList>
                        )}
                    {picked.length > 0 && (
                        <>
                            <MobileCaption>{`Scanned (${picked.length})`}</MobileCaption>
                            <MobileList>
                                {picked.map((l: any) => (
                                    <CartonRow key={l.id} line={l} done />
                                ))}
                            </MobileList>
                        </>
                    )}
                </>
            )}
        </div>
    );
}

function CartonRow({ line, done }: { line: any; done?: boolean }) {
    return (
        <MobileRow
            style={done ? { background: '#eef7ee' } : undefined}
            title={
                <span style={{ color: done ? '#0a3e0a' : '#00309c' }}>
                    {done ? '✓ ' : ''}{line.batch_number || 'bulk line'}
                </span>
            }
            meta={`${line.item_code || ''}${line.picked_by ? ` · ${line.picked_by}` : ''}`}
            trail={
                <b style={{ whiteSpace: 'nowrap' }}>
                    {num(line.qty_picked).toLocaleString()} {line.item_uom || ''}
                </b>
            }
        />
    );
}

function Row({ label, value }: { label: string; value: string }) {
    return (
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13, padding: '2px 0' }}>
            <span style={{ color: 'var(--terras-mobile-text-2)' }}>{label}</span>
            <span style={{ fontWeight: 'bold', textAlign: 'right' }}>{value}</span>
        </div>
    );
}
