/**
 * The weigh scale's serial wire format, decoded from the test indicator
 * (9600 8N1, ~3 frames/s in continuous mode, one frame per PRINT press in
 * print-on-key mode):
 *
 *   '=' + weight right-aligned in 7 chars + status byte + '\r'    e.g. "=  14.05B\r"
 *
 * Status byte, base 0x40: bit 1 (0x02) = stable, bit 0 (0x01) = at zero, so
 * '@' moving, 'B' stable, 'A' zero settling, 'C' zero stable. No unit is sent
 * (kg assumed). Frames arrive cut off now and then, and the port spits junk
 * right after opening: anything that doesn't match whole is dropped.
 *
 * A different factory scale = adjust FRAME (and the tests next to this file).
 * Plain erasable TypeScript only, so `node --test` runs it without a build.
 */

export const STABLE_FRAMES = 3;          // stable readings in a row before "Use weight" takes one
export const STABLE_SPREAD_KG = 0.05;    // one display step: the last digit wobbles while stable
export const CAPTURE_TIMEOUT_MS = 10000; // "Use weight" gives up waiting after this
export const CONTINUOUS_GAP_MS = 500;    // two frames closer than this = continuous mode

export interface ScaleFrame { weight: number; stable: boolean; zero: boolean }
export interface ScaleReading extends ScaleFrame { at: number }

const FRAME = /=([ \d.+-]{7})([\x40-\x4F])\r/g;
const MAX_REST = 64; // a port that never sends '\r' must not grow the buffer forever

/** Pull every whole frame out of `buf`; `rest` is the tail after the last '\r',
 *  to be prepended to the next chunk. */
export function parseFrames(buf: string): { frames: ScaleFrame[]; rest: string } {
    const frames: ScaleFrame[] = [];
    for (const m of buf.matchAll(FRAME)) {
        const weight = parseFloat(m[1]);
        if (Number.isNaN(weight)) continue;
        const code = m[2].charCodeAt(0);
        frames.push({ weight, stable: (code & 0x02) !== 0, zero: (code & 0x01) !== 0 });
    }
    const rest = buf.slice(buf.lastIndexOf('\r') + 1);
    return { frames, rest: rest.slice(-MAX_REST) };
}

/** The newest weight once the last STABLE_FRAMES readings are all stable,
 *  non-zero, positive and within one display step of each other; else null. */
export function settledWeight(history: ScaleReading[]): number | null {
    const last = history.slice(-STABLE_FRAMES);
    if (last.length < STABLE_FRAMES) return null;
    if (!last.every(r => r.stable && !r.zero && r.weight > 0)) return null;
    const ws = last.map(r => r.weight);
    if (Math.max(...ws) - Math.min(...ws) > STABLE_SPREAD_KG + 1e-9) return null;
    return last[last.length - 1].weight;
}
