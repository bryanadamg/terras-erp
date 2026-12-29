/**
 * Pick a BOM line's sub-BOM from the same-item candidates, as an order would
 * (backend `mrp_service.pick_sub_bom`): the one the line names, else the BOM whose
 * variant attributes match the line's exactly, else the item's attribute-less (base)
 * BOM. An item can own several of either; orders use the chosen default, else the
 * oldest, while the API lists newest first.
 */
export function matchSubBOM(candidates: any[], line: any): any | undefined {
    const named = line.sub_bom?.id ?? line.sub_bom_id;
    const own = named && candidates.find((b: any) => b.id === named);
    if (own) return own;
    const ordered = [...candidates].sort((a, b) =>
        Number(!!b.is_default) - Number(!!a.is_default)
        || String(a.created_at || '').localeCompare(String(b.created_at || '')));
    const lineAttrs = [...(line.attribute_value_ids || [])].map(String).sort();
    const exact = ordered.find((b: any) => {
        const bAttrs = [...(b.attribute_value_ids || [])].map(String).sort();
        return bAttrs.length === lineAttrs.length && bAttrs.every((id, idx) => id === lineAttrs[idx]);
    });
    return exact || ordered.find((b: any) => (b.attribute_value_ids || []).length === 0);
}
