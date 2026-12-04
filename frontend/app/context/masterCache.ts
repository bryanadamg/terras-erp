'use client';

/**
 * The master-data cache (locations, attributes, partners, the full item index...)
 * lives in IndexedDB, not localStorage. localStorage caps an origin at ~5M chars,
 * and the item index alone reaches that once the legacy items are migrated (16k
 * items ≈ 4.5M chars) — a full quota threw on every write, so the cache never
 * held and every page load re-pulled the whole master set.
 *
 * Best-effort throughout: a private window or blocked storage just means no cache.
 */

export interface MasterCache { timestamp: number; data: Record<string, any> }

const DB_NAME = 'terras';
const STORE = 'kv';
const KEY = 'master_cache_v8';

let dbPromise: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
    if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore(STORE);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        dbPromise.catch(() => { dbPromise = null; });
    }
    return dbPromise;
}

function request<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return openDb().then(db => new Promise<T>((resolve, reject) => {
        const req = run(db.transaction(STORE, mode).objectStore(STORE));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    }));
}

// The v7 localStorage copy is dead weight against the quota the auth token and UI
// prefs share — drop it once.
try { if (typeof window !== 'undefined') localStorage.removeItem('terras_master_cache_v7'); } catch { /* blocked */ }

export function readMasterCache(): Promise<MasterCache | undefined> {
    return request<MasterCache | undefined>('readonly', s => s.get(KEY)).catch(() => undefined);
}

// Writes are read-modify-write merges from several refreshers at once, so they run
// one after another or a slow one would overwrite a newer slice.
let queue: Promise<unknown> = Promise.resolve();
export function updateMasterCache(next: (prev: MasterCache | undefined) => MasterCache | undefined): Promise<void> {
    const run = queue.then(async () => {
        const value = next(await readMasterCache());
        if (value) await request('readwrite', s => s.put(value, KEY));
    });
    queue = run.catch(() => {});
    return run.catch(e => console.warn('[masterCache] write failed', e));
}

export function clearMasterCache(): Promise<void> {
    const run = queue.then(() => request('readwrite', s => s.delete(KEY)));
    queue = run.catch(() => {});
    return run.then(() => {}, () => {});
}
