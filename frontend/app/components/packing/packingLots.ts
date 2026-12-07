import { API_BASE } from '../shared/apiBase';
import { lotSizeKey, lotSizeLabel } from '../shared/LotChips';

/** A lot of a different size from the order's SO line — mirror of the server's
 *  `packing_service.assert_lot_sizes_match` (folded size name; unsized lots and
 *  orders with no size never mismatch). */
export const packingSizeMismatch = (lot: any, orderSize: string | null | undefined): boolean => {
    const want = (orderSize || '').trim().toLowerCase();
    const have = (lotSizeLabel(lot) || '').trim().toLowerCase();
    return !!want && !!have && want !== have;
};

/** Client mirror of `stock_service._generate_variant_key`: sorted attribute ids,
 *  then the colour folded in as a trailing `c:<uuid>`. */
export const variantKeyOf = (attrIds: any[], colorId: any): string =>
    [...attrIds.map(String).sort(), ...(colorId ? [`c:${colorId}`] : [])].join(',');

/**
 * The lots a packing order can draw: stock on hand at its source location, in its
 * shade, not REJECTED. Quarantine-held lots come back counted, not offered — the
 * server hard-blocks packing them (assert_lots_released), so offering them would
 * just be a checkbox that always 400s on submit.
 *
 * An order holding lots (ticked on New Packing Order / claimed off Quarantine
 * Packing) is offered only those while any still has stock: it was cut to pack
 * that pile out, and showing the other free lots beside it is how one gets ticked
 * by mistake. Once the pile is drained, the free pool comes back.
 */
export async function fetchPackingLots(authFetch: any, po: any): Promise<{ available: any[]; heldCount: number }> {
    if (!po.source_location_id) return { available: [], heldCount: 0 };
    // `variant_key` scopes the fetch to the shade this order is packing. Two MOs of
    // the same FG in different colours share a hold bin, so the unscoped (item,
    // location) fetch offered the other colour's lots as if they were packable —
    // and the pack endpoint refuses them. The match rule lives on the server
    // (stock_service.variant_matches) so the picker and the gate can't drift; an
    // order with no variant of its own (packing to stock) still sees the whole pool.
    const vq = po.variant_key ? `&variant_key=${encodeURIComponent(po.variant_key)}` : '';
    const res = await authFetch(
        `${API_BASE}/batches?item_id=${po.item_id}&location_id=${po.source_location_id}${vq}&limit=200&with_source_lots=true&for_packing_order_id=${po.id}`
    );
    const list = res.ok ? (await res.json() || []) : [];
    const withStock = (list || []).filter((b: any) => (b.remaining ?? 0) > 0 && b.quality_status !== 'REJECTED');
    const free = withStock.filter((b: any) => !b.held);
    const own = free.filter((b: any) => String(b.locked_packing_order_id || '') === String(po.id));
    return { available: own.length ? own : free, heldCount: withStock.filter((b: any) => b.held).length };
}

/**
 * The lots the pack form preselects — and the Kartu Packing prints — most specific first:
 *  1. the lots this order holds — the pile it was cut for;
 *  2. else, on an order for a sized SO line, that size's lots (the server refuses
 *     any other size — packingSizeMismatch);
 *  3. else the ready pool, as far as ONE size: the draw is FIFO and the server
 *     refuses a box straddling two sizes, so the oldest lot's size leads. This step
 *     alone once preselected an older L lot for an XL order and left its own held
 *     XL lot unchecked.
 * Unsized lots are unknown, not a different size, so they ride along.
 */
export function defaultPackingLots(available: any[], po: any): any[] {
    const allowed = available.filter((b: any) => !packingSizeMismatch(b, po.size_label));
    const held = allowed.filter((b: any) => String(b.locked_packing_order_id || '') === String(po.id));
    if (held.length) return held;
    if (po.size_label) return allowed;
    const oldest = allowed[allowed.length - 1];  // /batches is newest-first
    const leadSize = oldest ? lotSizeKey(oldest) : null;
    return leadSize
        ? allowed.filter((b: any) => {
            const k = lotSizeKey(b);
            return k === null || k === leadSize;
        })
        : allowed;
}
