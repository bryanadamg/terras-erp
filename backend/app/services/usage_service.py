"""What still uses a record, asked before deleting it.

Asked of every foreign key rather than left to the database: many of them cascade or
go null, so the delete would go through and quietly strip the record off that history."""
from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.db.base import Base

# What a user calls the records. A table missing here still counts, under its own name.
USAGE_LABELS = {
    "bom_values": "BOMs",
    "boms": "BOMs",
    "bom_lines": "BOM materials",
    "bom_line_values": "BOM materials",
    "bom_operations": "BOM routing steps",
    "colors": "color codes",
    "dye_recipe_attribute_values": "dye recipes",
    "dye_recipe_finishing": "dye recipe finishing steps",
    "dye_recipe_lines": "dye recipe chemicals",
    "dye_recipe_wash_baths": "dye recipe wash baths",
    "dyeing_runs": "dyeing baths",
    "dyeing_run_chemicals": "dyeing bath chemicals",
    "goods_receipt_lines": "goods receipt lines",
    "lab_dip_requests": "lab dip requests",
    "manufacturing_order_values": "manufacturing orders",
    "loom_tunings": "loom tuning records",
    "mo_completions": "production logs",
    "mo_completion_items": "materials used in production logs",
    "mo_planned_components": "planned materials of manufacturing orders",
    "packing_completions": "packing logs",
    "packing_completion_materials": "materials used in packing logs",
    "packing_order_materials": "packing order materials",
    "packing_order_values": "packing orders",
    "pr_bom_entries": "production run lines",
    "purchase_order_line_values": "purchase order lines",
    "sales_order_line_values": "sales order lines",
    "sample_attribute_values": "samples",
    "sample_requests": "sample requests",
    "stock_balance_values": "stock balances",
    "stock_ledger": "stock movements",
    "stock_ledger_values": "stock movements",
    "stock_reservations": "stock reservations",
    "batches": "lots",
}


def usage_counts(db: Session, target: str, ids: list, own: tuple[str, ...] = ()) -> dict[str, int]:
    """Rows per table pointing at any of `ids` through a foreign key to `target`
    ("locations.id"). `own` names the tables that are part of the record itself."""
    counts: dict[str, int] = {}
    for table in Base.metadata.tables.values():
        if table.name in own:
            continue
        cols = [c for c in table.columns for fk in c.foreign_keys if fk.target_fullname == target]
        if not cols:
            continue
        owner = table.c.id if "id" in table.c else next(c for c in table.primary_key if c not in cols)
        n = db.execute(select(func.count(func.distinct(owner))).where(or_(*[c.in_(ids) for c in cols]))).scalar()
        if n:
            counts[table.name] = n
    return counts


def as_usage(counts: dict[str, int]) -> list[dict]:
    """Labelled, most first."""
    return [
        {"label": USAGE_LABELS.get(name, name.replace("_", " ")), "count": n}
        for name, n in sorted(counts.items(), key=lambda kv: -kv[1])
    ]


def refuse_if_used(used: list[dict], what: str, instead: str) -> None:
    if used:
        listed = ", ".join(f"{u['count']} {u['label']}" for u in used[:4])
        more = " and more" if len(used) > 4 else ""
        raise HTTPException(status_code=400, detail=f"{what} can't be deleted because it is used by {listed}{more}. {instead}")
