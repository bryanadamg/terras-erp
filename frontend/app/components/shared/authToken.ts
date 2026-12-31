// Access token (15 min, localStorage) + refresh token (httpOnly cookie the
// server rotates on /auth/refresh) — the terras-crm/terras-sku session model.
// The access token stays in localStorage rather than memory: the refresh cookie
// is callable by any script on the page anyway, so memory buys little against
// XSS, and keeping it lets the cold-start redirect and every reader stay as-is.
import { API_BASE } from './apiBase';

const KEY = 'access_token';

export const getAccessToken = () => localStorage.getItem(KEY);
export const setAccessToken = (token: string) => localStorage.setItem(KEY, token);

let inflight: Promise<string | null> | null = null;

/**
 * Swap the refresh cookie for a new access token. Single-flight in this tab,
 * and serialised across tabs with a Web Lock: the server refuses a refresh token
 * the second time it sees it, so two tabs rotating the same cookie at once would
 * sign one of them out. `stale` is the token the caller found wanting — if
 * another tab already replaced it, that one is used instead of rotating again.
 * Null means the server refused (401): the session is over. Anything else that
 * goes wrong (no network, server restarting) throws, so it can't pass for that.
 */
export function refreshAccessToken(stale: string | null = getAccessToken()): Promise<string | null> {
    inflight ??= (async () => {
        const run = async () => {
            const current = getAccessToken();
            if (current && current !== stale) return current;
            const res = await fetch(`${API_BASE}/auth/refresh`, { method: 'POST', credentials: 'include' });
            if (res.status === 401) return null;
            if (!res.ok) throw new Error(`Session refresh failed (HTTP ${res.status})`);
            const { access_token } = await res.json();
            setAccessToken(access_token);
            return access_token as string;
        };
        return navigator.locks ? navigator.locks.request('terras-auth-refresh', run) : run();
    })().finally(() => { inflight = null; });
    return inflight;
}

/** fetch with the bearer token; on a 401, refresh once and retry. A 401 returned from here means signed out. */
export async function authedFetch(url: string, options: any = {}): Promise<Response> {
    const send = (token: string | null) =>
        fetch(url, { ...options, headers: { ...options.headers, Authorization: `Bearer ${token}` } });
    const token = getAccessToken();
    const res = await send(token);
    if (res.status !== 401) return res;
    const fresh = await refreshAccessToken(token);
    return fresh ? send(fresh) : res;
}

/** Seconds until the stored access token expires (negative once it has). */
export function accessTokenTtl(): number {
    const token = getAccessToken();
    try {
        const { exp } = JSON.parse(atob(token!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        return exp - Date.now() / 1000;
    } catch {
        return -1;
    }
}

/** Server-side end of this device's session; the caller clears local state. */
export function endServerSession() {
    fetch(`${API_BASE}/auth/logout`, { method: 'POST', credentials: 'include' }).catch(() => {});
}
