'use client';

/**
 * Owns the USB weigh scale for one log screen through Chrome/Edge's Web Serial
 * API (a plain USB-RS232 adapter; its driver belongs to the PC, not the ERP).
 *
 * - Chrome asks for the port once (connect()); after that getPorts() remembers
 *   it, so the next log screen opens it without a prompt, and replugging the
 *   cable reopens it by itself.
 * - Continuous scales stream ~3 frames/s: capture() takes a weight only once it
 *   has settled (settledWeight), waiting up to CAPTURE_TIMEOUT_MS.
 * - Print-on-key scales send one frame per PRINT press: a stable, non-zero one
 *   fills straight away. The mode is told apart by the gap between frames, and a
 *   lone frame is held for one gap so a continuous stream's first frame never
 *   fills on its own.
 * - Typing stays possible throughout: this only ever calls onWeight.
 */

import { useEffect, useRef, useState } from 'react';
import {
    parseFrames, settledWeight, ScaleFrame, ScaleReading,
    STABLE_FRAMES, CAPTURE_TIMEOUT_MS, CONTINUOUS_GAP_MS,
} from './scaleProtocol';

const PORT_OPTIONS = { baudRate: 9600, dataBits: 8, stopBits: 1, parity: 'none' };

export type ScaleError = 'scale_unstable' | 'scale_busy' | 'scale_lost';

// A port closes asynchronously. Closing the log and reopening it at once would
// otherwise try to open a port that is still shutting down and read as "busy".
let closing: Promise<void> = Promise.resolve();

export function useScale(onWeight: (kg: number) => void) {
    // Web Serial types aren't in TS's DOM lib; tsconfig is non-strict, so `any`.
    const serial: any = typeof navigator !== 'undefined' ? (navigator as any).serial : undefined;
    const supported = !!serial;

    const [connected, setConnected] = useState(false);
    const [reading, setReading] = useState<ScaleReading | null>(null);
    const [waiting, setWaiting] = useState(false);
    const [continuous, setContinuous] = useState(false);
    const [error, setError] = useState<ScaleError | null>(null);

    const onWeightRef = useRef(onWeight);
    useEffect(() => { onWeightRef.current = onWeight; }, [onWeight]);

    const alive = useRef(true);
    const portRef = useRef<any>(null);
    const opening = useRef(false); // StrictMode mounts twice: never race two open()s
    const readerRef = useRef<any>(null);
    const history = useRef<ScaleReading[]>([]);
    const lastAt = useRef(0);
    const continuousRef = useRef(false);
    const waitingRef = useRef(false);
    const waitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const printTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

    const stopWaiting = () => {
        waitingRef.current = false;
        if (waitTimer.current) clearTimeout(waitTimer.current);
        waitTimer.current = null;
        setWaiting(false);
    };

    const fill = (kg: number) => { setError(null); onWeightRef.current(kg); };

    const onFrame = (f: ScaleFrame) => {
        const now = performance.now();
        if (lastAt.current && now - lastAt.current < CONTINUOUS_GAP_MS && !continuousRef.current) {
            continuousRef.current = true;
            setContinuous(true);
        }
        lastAt.current = now;
        if (printTimer.current) { clearTimeout(printTimer.current); printTimer.current = null; }

        const r: ScaleReading = { ...f, at: now };
        history.current = [...history.current, r].slice(-STABLE_FRAMES);
        setReading(r);

        if (!continuousRef.current) {
            if (f.stable && !f.zero && f.weight > 0) {
                printTimer.current = setTimeout(() => { printTimer.current = null; fill(f.weight); }, CONTINUOUS_GAP_MS);
            }
        } else if (waitingRef.current) {
            const w = settledWeight(history.current);
            if (w !== null) { stopWaiting(); fill(w); }
        }
    };

    const lost = (port: any) => {
        if (!alive.current || portRef.current !== port) return;
        portRef.current = null;
        readerRef.current = null;
        history.current = [];
        lastAt.current = 0;
        continuousRef.current = false;
        stopWaiting();
        setContinuous(false);
        setConnected(false);
        setReading(null);
        setError('scale_lost');
        port.close().catch(() => {});
    };

    const readLoop = async (port: any) => {
        const decoder = new TextDecoder();
        let rest = '';
        const reader = port.readable.getReader();
        readerRef.current = reader;
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                const parsed = parseFrames(rest + decoder.decode(value, { stream: true }));
                rest = parsed.rest;
                if (alive.current) parsed.frames.forEach(onFrame);
            }
        } catch { /* cable pulled mid-read */ }
        try { reader.releaseLock(); } catch { /* already released */ }
        lost(port);
    };

    const open = async (port: any) => {
        if (opening.current) return;
        opening.current = true;
        try {
            await closing;
            if (!alive.current || portRef.current) return;
            await port.open(PORT_OPTIONS);
        } catch {
            // InvalidStateError / NetworkError: another tab or program holds it.
            if (alive.current) setError('scale_busy');
            return;
        } finally {
            opening.current = false;
        }
        if (!alive.current) { port.close().catch(() => {}); return; }
        portRef.current = port;
        setError(null);
        setConnected(true);
        readLoop(port);
    };

    const connect = async () => {
        if (!serial) return;
        let port: any;
        try { port = await serial.requestPort(); } catch { return; } // picker closed
        await open(port);
    };

    const capture = () => {
        setError(null);
        const w = settledWeight(history.current);
        if (w !== null) { fill(w); return; }
        waitingRef.current = true;
        setWaiting(true);
        waitTimer.current = setTimeout(() => {
            if (!waitingRef.current) return;
            stopWaiting();
            setError('scale_unstable');
        }, CAPTURE_TIMEOUT_MS);
    };

    useEffect(() => {
        if (!serial) return;
        alive.current = true;
        // ponytail: takes the first remembered port; pick by usbVendorId if a PC ever has two adapters.
        serial.getPorts().then((ports: any[]) => { if (ports[0]) open(ports[0]); });
        const onConnect = (e: any) => { if (!portRef.current) open(e.target); };
        const onDisconnect = (e: any) => lost(e.target);
        serial.addEventListener('connect', onConnect);
        serial.addEventListener('disconnect', onDisconnect);
        return () => {
            alive.current = false;
            serial.removeEventListener('connect', onConnect);
            serial.removeEventListener('disconnect', onDisconnect);
            if (waitTimer.current) clearTimeout(waitTimer.current);
            if (printTimer.current) clearTimeout(printTimer.current);
            const port = portRef.current, reader = readerRef.current;
            portRef.current = null;
            readerRef.current = null;
            closing = (async () => {
                try { await reader?.cancel(); } catch { /* gone */ }
                try { reader?.releaseLock(); } catch { /* released by the loop */ }
                try { await port?.close(); } catch { /* gone */ }
            })();
        };
        // Mount/unmount only: open/lost read refs, not render state.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    return { supported, connected, reading, waiting, continuous, error, connect, capture };
}
