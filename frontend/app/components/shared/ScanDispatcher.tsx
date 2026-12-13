'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { Html5QrcodeScanner } from 'html5-qrcode';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import { XPLoading } from './xpTheme';
import { field as xpInputBase } from '@bryanadamg/terras-ui/styles';
import { ScreenHeader } from '../mobile/MobileShell';
import { Button } from '@bryanadamg/terras-ui/components/Button';
import { Callout } from '@bryanadamg/terras-ui/components/MasterDetail';
import { MobileCaption, MobileList } from '@bryanadamg/terras-ui/components/MobileList';
import { API_BASE } from './apiBase';
import { useScannerFocus } from '@bryanadamg/terras-ui/scanner';

// One camera per session: the branch views are only mounted after a code has
// already been decoded here, so their own readers never race this one.
const MobileScannerView = dynamic(() => import('../mobile/ScannerView'), { ssr: false });
// PC: a scanned Kartu Kerja opens the same log form as the Work Orders page —
// one form for lots/beams/substitutes, and its bag label pops up after the save.
const WOCompletionModal = dynamic(() => import('../manufacturing/WOCompletionModal'), { ssr: false });
const PickScanView = dynamic(() => import('../mobile/PickScanView'), { ssr: false });
const PackingScanView = dynamic(() => import('../mobile/PackingScanView'), { ssr: false });


// Same local shape PickScanView/PackingScanView/MobileScannerView each keep.
const xpInput: React.CSSProperties = xpInputBase({ fontSize: 13, height: 'auto', padding: '6px 8px', width: '100%', boxSizing: 'border-box' });

const isUUID = (s: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

type ScanMode = 'wo' | 'pick' | 'packing';

interface Branch {
    mode: ScanMode;
    /** ANY of these opens the branch; empty = open to any authenticated user. */
    permissions: string[];
    /** Shown when the scan is valid but the user is not allowed to act on it. */
    denied: string;
}

/**
 * Which screen a decoded code belongs to. The prefixes are already disjoint —
 * a WO QR is a bare UUID, everything else is a typed document code — so the
 * routing is total and needs no user choice.
 *
 * PU- (a carton) goes to the pick screen rather than packing: with a pick list
 * open it picks the carton, and with nothing open both screens do the identical
 * "what is this box" report, so pick is the strictly larger behaviour.
 */
const BRANCHES: Record<ScanMode, Branch> = {
    wo: { mode: 'wo', permissions: [], denied: '' },
    pick: {
        mode: 'pick',
        permissions: ['pick_list.scan'],
        denied: 'That is a pick code, but your account cannot pick.',
    },
    packing: {
        mode: 'packing',
        permissions: ['packing_order.log'],
        denied: 'That is a packing code, but your account cannot pack.',
    },
};

function classify(raw: string): { mode: ScanMode; code: string } | null {
    const code = raw.trim();
    if (!code) return null;
    const upper = code.toUpperCase();
    // WO ids are lowercase; a USB scanner with Caps Lock on types them uppercase.
    if (isUUID(code)) return { mode: 'wo', code: code.toLowerCase() };
    // PK- is the legacy pick-list prefix from when the table was packing_orders.
    if (upper.startsWith('PL-') || upper.startsWith('PK-')) return { mode: 'pick', code };
    if (upper.startsWith('PU-')) return { mode: 'pick', code };
    if (upper.startsWith('PCK-')) return { mode: 'packing', code };
    return null;
}

/**
 * The single scan entry point for the whole app.
 *
 * Every floor code — WO QR (UUID), PL-/PK- pick list, PU- carton, PCK- packing
 * order — is decoded here and handed to whichever screen owns it. Before this
 * existed there were three camera pages and the floor had to know which one a
 * label belonged to; each page could already *recognise* the other two's codes,
 * it just refused them with a "go to /pick-scan" string instead of going there.
 *
 * The branch screens keep their own post-scan loops (WO: material form; pick:
 * scan-scan-scan with the camera never leaving; packing: qty form) — those are
 * genuinely different jobs. Only the entry is shared.
 *
 * Nothing is prefetched here on purpose. The WO screen needs the whole MO tree
 * plus BOMs and stock balances, which used to load before the camera opened and
 * made a picker wait on manufacturing data to scan a carton. That fetch now runs
 * only after a UUID actually lands.
 */
export default function ScanDispatcher({ onClose }: { onClose: () => void }) {
    const { items, workCenters, authFetch } = useData() as any;
    const { hasAnyPermission } = useUser();
    const isMobile = useIsMobile();
    const router = useRouter();

    const [mode, setMode] = useState<ScanMode | null>(null);
    const [seedCode, setSeedCode] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [manualCode, setManualCode] = useState('');

    // WO payload — fetched lazily, only once a WO code has been scanned.
    const [woLoading, setWoLoading] = useState(false);
    const [localMOs, setLocalMOs] = useState<any[]>([]);
    // PC log target: the scanned WO (flat-list shape the log form reads) + its MO.
    const [logTarget, setLogTarget] = useState<{ mo: any; wo: any } | null>(null);

    const scannerRef = useRef<Html5QrcodeScanner | null>(null);
    const scanLockRef = useRef(false);
    const inputRef = useRef<HTMLInputElement | null>(null);
    // A scanned Kartu Kerja used to go nowhere: nothing on this page had focus.
    useScannerFocus(inputRef, !mode && !woLoading);

    // Phone WO screen only: it walks the MO tree itself. Holds just the order that
    // owns the scanned WO (whatever its level, shared components included) — it used
    // to pull every MO in the plant, capped at 9999, to find one.
    const lastWORef = useRef<string | null>(null);
    const loadWOData = useCallback(async (woId?: string): Promise<boolean> => {
        const id = woId ?? lastWORef.current;
        if (!id) return false;
        const woRes = await authFetch(`${API_BASE}/work-orders?wo_id=${encodeURIComponent(id)}`);
        const wo = woRes.ok ? (await woRes.json()).items?.[0] : null;
        const moRes = wo ? await authFetch(`${API_BASE}/manufacturing-orders/${wo.mo_id}`) : null;
        const mo = moRes?.ok ? await moRes.json() : null;
        if (!mo) return false;
        lastWORef.current = id;
        setLocalMOs([mo]);
        return true;
    }, [authFetch]);

    const route = useCallback(async (raw: string) => {
        // An SPK Produksi QR carries the MO code (a root MO's code starts PR-, a
        // child's MO-): open Manufacturing Orders searched to it, which resolves a
        // child to its root row. Disjoint from PL-/PK-/PU-/PCK-.
        const mo = raw.trim();
        if (/^(MO|PR)-/i.test(mo)) {
            onClose();
            router.push(`/manufacturing-orders?mo=${encodeURIComponent(mo)}`);
            return;
        }
        const hit = classify(raw);
        if (!hit) {
            setError(`"${raw.trim().slice(0, 24)}" is not a code this app prints. Expected a Work Order QR, an SPK Produksi QR (MO code), PL- (pick list), PU- (carton) or PCK- (packing order).`);
            return;
        }
        const branch = BRANCHES[hit.mode];
        if (branch.permissions.length && !hasAnyPermission(...branch.permissions)) {
            setError(branch.denied);
            return;
        }
        setError(null);
        setSeedCode(hit.code);
        if (hit.mode === 'wo') {
            // Tear the camera down first: the WO screen opens its own once the
            // data lands, and two live streams on one page fight for the device.
            setWoLoading(true);
            await scannerRef.current?.clear().catch(() => {});
            scannerRef.current = null;
            try {
                if (isMobile) {
                    await loadWOData(hit.code);
                } else {
                    // Only this WO and its MO — not every order plus the whole stock table.
                    const woRes = await authFetch(`${API_BASE}/work-orders?wo_id=${encodeURIComponent(hit.code)}`);
                    const wo = woRes.ok ? (await woRes.json()).items?.[0] : null;
                    const moRes = wo ? await authFetch(`${API_BASE}/manufacturing-orders/${wo.mo_id}`) : null;
                    const mo = moRes?.ok ? await moRes.json() : null;
                    if (!wo || !mo) {
                        setError(`Work order "${hit.code.slice(0, 8)}..." not found.`);
                        return;
                    }
                    setLogTarget({ mo, wo });
                }
            } finally { setWoLoading(false); }
        }
        setMode(hit.mode);
    }, [hasAnyPermission, loadWOData, isMobile, authFetch, router, onClose]);

    // Camera runs only while no branch has taken over.
    useEffect(() => {
        if (mode || woLoading) return;
        const timer = setTimeout(() => {
            if (!document.getElementById('scan-dispatch-reader')) return;
            const qrbox = (vw: number, vh: number) => {
                const size = Math.max(180, Math.floor(Math.min(vw, vh) * 0.7));
                return { width: size, height: size };
            };
            const scanner = new Html5QrcodeScanner('scan-dispatch-reader', {
                fps: 10,
                qrbox,
                // Native BarcodeDetector (Android Chrome) beats the JS decoder;
                // torch matters in a dark dye-house; continuous focus at 720p
                // stops the library opening a blurry fixed-focus stream.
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
                    if (scanLockRef.current) return;   // decoder repeats the same frame
                    scanLockRef.current = true;
                    route(decodedText).finally(() => {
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
    }, [mode, woLoading, route]);

    const back = useCallback(() => {
        setMode(null);
        setLogTarget(null);
        setSeedCode(null);
        setError(null);
        setManualCode('');
    }, []);

    if (mode === 'pick') {
        return <PickScanView authFetch={authFetch} initialCode={seedCode || undefined} onClose={back} />;
    }
    if (mode === 'packing') {
        return <PackingScanView authFetch={authFetch} initialCode={seedCode || undefined} onClose={back} />;
    }
    if (mode === 'wo') {
        if (isMobile) {
            return (
                <MobileScannerView
                    manufacturingOrders={localMOs}
                    workCenters={workCenters}
                    items={items || []}
                    authFetch={authFetch}
                    initialWOId={seedCode || undefined}
                    onLookupWO={loadWOData}
                    onRefresh={() => { loadWOData(); }}
                    onClose={back}
                />
            );
        }
        if (!logTarget) return null;
        // Save -> its bag label (if the log made a lot) -> close -> back to the scan box.
        return <WOCompletionModal mo={logTarget.mo} workOrder={logTarget.wo} onSaved={() => {}} onClose={back} />;
    }

    if (woLoading) return <XPLoading label="Loading work order..." />;

    return (
        <div className="ui-scale-exempt terras-touch" style={{ background: 'var(--terras-mobile-ground, #f2f5fb)', minHeight: 'var(--app-vh)', padding: 10 }}>
            <div style={{ maxWidth: 520, margin: '0 auto' }}>
                <ScreenHeader title="Scanner" onBack={onClose} />

                {error && <Callout tone="red" style={{ marginBottom: 10 }}><b>{error}</b></Callout>}

                <MobileCaption><i className="bi bi-camera-fill" aria-hidden="true" /> Scan</MobileCaption>
                <MobileList style={{ padding: 12, marginBottom: 10 }}>
                    <div id="scan-dispatch-reader" style={{ width: '100%' }} />
                </MobileList>

                <MobileCaption><i className="bi bi-keyboard-fill" aria-hidden="true" /> Or type a code</MobileCaption>
                <MobileList style={{ padding: 12, marginBottom: 10 }}>
                    {/* Also the USB-wedge path: a keyboard-emulating scanner types
                        the code here and submits with Enter. */}
                    <input
                        ref={inputRef}
                        autoFocus
                        style={xpInput}
                        placeholder="PL-00001, PU-20260802-0001, PCK-00001"
                        value={manualCode}
                        onChange={e => setManualCode(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { route(manualCode); setManualCode(''); } }}
                    />
                    <Button
                        tone="primary"
                        size="touch"
                        icon={<i className="bi bi-arrow-return-left" aria-hidden="true" />}
                        onClick={() => { route(manualCode); setManualCode(''); }}
                        style={{ marginTop: 8 }}
                    >
                        Open
                    </Button>
                </MobileList>

                <MobileCaption><i className="bi bi-info-circle" aria-hidden="true" /> This scanner opens</MobileCaption>
                <MobileList style={{ padding: 12 }}>
                    <div style={{ fontSize: 13, color: 'var(--terras-mobile-text-2)', lineHeight: 1.7 }}>
                        <div><strong>Kartu Kerja QR</strong> — log production on a work order</div>
                        <div><strong>PL-</strong> pick list — pick cartons onto an order</div>
                        <div><strong>PU-</strong> carton label — pick it, or identify it</div>
                        <div><strong>PCK-</strong> packing order — log cartons packed</div>
                    </div>
                </MobileList>
            </div>
        </div>
    );
}
