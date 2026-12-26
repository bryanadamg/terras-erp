import { API_BASE } from './apiBase';

type Fetch = (url: string, options?: any) => Promise<Response>;

/**
 * One page of Color Library codes for a picker.
 *
 * With a Colors variant picked (e.g. ARMY P11) only the codes linked to it are
 * listed. When none of them match, every code is searched instead and `unlinked`
 * is set, so a variant nobody has linked yet never leaves the picker empty.
 */
export async function searchColors(
    authFetch: Fetch, term: string, variantValueId?: string | null,
): Promise<{ rows: any[]; unlinked: boolean } | null> {
    const get = async (variant?: string) => {
        const p = new URLSearchParams({ search: term.trim(), size: variant ? '100' : '20' });
        if (variant) p.set('variant_attribute_value_id', variant);
        const res = await authFetch(`${API_BASE}/colors?${p}`);
        if (!res.ok) return null;
        const data = await res.json();
        return (Array.isArray(data) ? data : (data.items || [])) as any[];
    };
    try {
        if (variantValueId) {
            const linked = await get(variantValueId);
            if (linked === null || linked.length > 0) return linked && { rows: linked, unlinked: false };
        }
        const rows = await get();
        return rows && { rows, unlinked: !!variantValueId };
    } catch {
        return null; // transient
    }
}

/** The value of `attr` (the Colors attribute) among a record's picked values. */
export const pickedValueOf = (attr: any, valueIds: string[] | undefined): string | undefined =>
    (valueIds || []).find(id => (attr?.values || []).some((v: any) => String(v.id) === String(id)));
