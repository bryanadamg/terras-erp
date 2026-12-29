/** The server's reason for a refused request (`detail`), or `fallback` when it gave
 *  none. Reads a clone, so the caller can still consume the response. */
export async function errorDetail(res: Response, fallback: string): Promise<string> {
    const body = await res.clone().json().catch(() => null);
    return typeof body?.detail === 'string' && body.detail ? body.detail : `${fallback} (HTTP ${res.status})`;
}

/** Whether a refusal is about a code or number already in use — the only one a form
 *  may answer by suggesting another code. */
export const isTaken = (detail: string) => /already exists/i.test(detail);

/** The next free code after a taken one: "SO-2026-12-00005" → "SO-2026-12-00006",
 *  "ABC" → "ABC-1". Counts on from the taken number: lists only hold the loaded page,
 *  so restarting at 1 kept suggesting the same code the server had just refused. */
export function nextCode(code: string, taken: (c: string) => boolean): string {
    const m = code.match(/^(.*)-(\d+)$/);
    const base = m ? m[1] : code;
    for (let n = m ? Number(m[2]) + 1 : 1; ; n++) {
        const next = `${base}-${String(n).padStart(m ? m[2].length : 1, '0')}`;
        if (!taken(next)) return next;
    }
}
