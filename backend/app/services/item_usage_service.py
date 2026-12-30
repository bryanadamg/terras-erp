"""Where an item is in use right now: the open orders for it and the BOMs around it."""
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.bom import BOM, BOMLine
from app.models.item import Item
from app.models.manufacturing import ManufacturingOrder as MO, MOCompletion, MOPlannedComponent
from app.models.partner import Partner
from app.models.production_run import ProductionRun
from app.models.purchase import PurchaseOrder, PurchaseOrderLine
from app.models.sales import SalesOrder, SalesOrderLine
from app.services.netting_service import ONGOING, OPEN_SO_STATUSES
from app.services.so_fulfilment_service import ordered_qty_in_stock_uom

LIMIT = 8


def _by_due(rows: list[dict]) -> list[dict]:
    return sorted(rows, key=lambda r: (r["due"] or datetime.max, r["code"]))


def _group(kind: str, rows: list[dict]) -> dict:
    return {"kind": kind, "total": len(rows), "orders": _by_due(rows)[:LIMIT]}


def _merge(rows) -> list[dict]:
    """Lines of one order (a colour or size each) become one row with the summed qty."""
    out: dict[str, dict] = {}
    for r in rows:
        o = out.setdefault(r["code"], r)
        if o is r:
            continue
        o["qty"] += r["qty"]
        if r.get("done") is not None:
            o["done"] += r["done"]
        o["due"] = min((d for d in (o["due"], r["due"]) if d), default=None)
    return list(out.values())


async def _sales(db: AsyncSession, item: Item) -> list[dict]:
    lines = (await db.execute(
        select(SalesOrder.po_number, SalesOrder.customer_name, SalesOrder.status,
               SalesOrderLine.qty, SalesOrderLine.qty_kg, SalesOrderLine.due_date)
        .join(SalesOrder, SalesOrder.id == SalesOrderLine.sales_order_id)
        .where(SalesOrderLine.item_id == item.id, SalesOrder.status.in_(OPEN_SO_STATUSES))
    )).all()
    stock_qty = [ordered_qty_in_stock_uom(l.qty, item.uom, l.qty_kg, item.weight_per_unit, item.weight_unit) for l in lines]
    # Ordered in yards. With no g/y to restate a line, every line stays in yards:
    # one item's orders must not mix units down the column.
    yards = any(q is None for q in stock_qty)
    return _merge(
        {"code": l.po_number, "party": l.customer_name, "status": l.status, "due": l.due_date,
         "qty": float(l.qty) if yards else q, "uom": "Yd" if yards else item.uom}
        for l, q in zip(lines, stock_qty)
    )


async def _purchase(db: AsyncSession, item: Item) -> list[dict]:
    rows = (await db.execute(
        select(PurchaseOrder.po_number, Partner.name, PurchaseOrder.status,
               PurchaseOrderLine.qty, PurchaseOrderLine.qty_received, PurchaseOrderLine.due_date)
        .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderLine.purchase_order_id)
        .outerjoin(Partner, Partner.id == PurchaseOrder.supplier_id)
        .where(PurchaseOrderLine.item_id == item.id,
               PurchaseOrder.status.notin_(("RECEIVED", "CANCELLED")))
    )).all()
    return _merge(
        {"code": r.po_number, "party": r.name, "status": r.status, "due": r.due_date,
         "qty": float(r.qty), "done": float(r.qty_received or 0), "uom": item.uom}
        for r in rows
    )


async def _mos(db: AsyncSession, party, *where) -> list[dict]:
    """Open MOs matching `where`. `rejected` also covers voided logs."""
    done = (
        select(func.coalesce(func.sum(MOCompletion.qty_completed), 0))
        .where(MOCompletion.mo_id == MO.id, MOCompletion.rejected.is_(False))
        .correlate(MO).scalar_subquery()
    )
    rows = (await db.execute(
        select(MO.code, party.label("party"), MO.status, MO.qty, done.label("done"),
               MO.target_end_date, Item.uom)
        .join(Item, Item.id == MO.item_id)
        .outerjoin(ProductionRun, ProductionRun.id == MO.production_run_id)
        .outerjoin(SalesOrder, SalesOrder.id == func.coalesce(MO.sales_order_id, ProductionRun.sales_order_id))
        .where(MO.status.in_(ONGOING), *where)
    )).all()
    return [{"code": r.code, "party": r.party, "status": r.status, "due": r.target_end_date,
             "qty": float(r.qty), "done": float(r.done), "uom": r.uom} for r in rows]


async def _boms(db: AsyncSession, *where) -> tuple[list[dict], int]:
    stmt = select(BOM.code, Item.name, BOM.is_default).join(Item, Item.id == BOM.item_id).where(BOM.active.is_(True), *where)
    total = (await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar() or 0
    rows = (await db.execute(stmt.order_by(BOM.is_default.desc(), BOM.created_at, BOM.code).limit(LIMIT))).all()
    return [{"code": r.code, "item_name": r.name, "is_default": r.is_default} for r in rows], total


async def item_usage(db: AsyncSession, item: Item, can) -> dict:
    out: dict = {"orders": []}
    if can("sales_order.view"):
        out["orders"].append(_group("sales", await _sales(db, item)))
    if can("manufacturing_order.view"):
        out["orders"].append(_group("making", await _mos(db, SalesOrder.po_number, MO.item_id == item.id)))
        out["orders"].append(_group("using", await _mos(
            db, Item.name, MO.id.in_(select(MOPlannedComponent.mo_id).where(MOPlannedComponent.item_id == item.id)))))
    if can("purchase_order.view"):
        out["orders"].append(_group("purchase", await _purchase(db, item)))
    if can("bom.view"):
        out["recipes"], out["recipes_total"] = await _boms(db, BOM.item_id == item.id)
        out["used_in"], out["used_in_total"] = await _boms(
            db, BOM.id.in_(select(BOMLine.bom_id).where(BOMLine.item_id == item.id)))
    return out
