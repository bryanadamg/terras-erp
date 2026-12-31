import uuid
from datetime import datetime, time

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session, aliased, selectinload
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func
from app.core.plant_day import plant_today
from app.db.session import get_db, get_async_db
from app.services import kpi_service, so_fulfilment_service
from app.services.netting_service import OPEN_SO_STATUSES
from app.api.auth import get_current_user, require_any_permission, user_has_permission, wo_scope_ok
from app.models.auth import User
from app.models.stock_balance import StockBalance
from app.models.stock_ledger import StockLedger
from app.models.item import Item
from app.models.location import Location
from app.models.sales import SalesOrder, SalesOrderLine
from app.models.manufacturing import ManufacturingOrder, MOPlannedComponent

router = APIRouter(prefix="/dashboard", tags=["dashboard"])

# The dashboard is the one route open to every authenticated user (it is where
# login lands), so the permission check has to happen per BLOCK of the payload
# rather than on the route: without this, a role denied Sales and Stock still read
# plant-wide order and stock figures off the landing page. A block the caller
# can't see is not computed at all, so the query cost goes with it.
STOCK_PERMS = ("stock_on_hand.view", "stock_ledger.view", "booking_stock.view")
SALES_PERMS = ("sales_order.view", "sales_order.create_pr", "production_run.view")
MFG_PERMS = ("manufacturing_order.view", "work_order.view", "production_run.view")

# Which permissions open each cached KPI. A key absent from the map is reference
# data (item counts), open like GET /items itself.
KPI_PERMS: dict[str, tuple[str, ...]] = {
    "low_stock": STOCK_PERMS,
    "active_wo": MFG_PERMS,
    "pending_wo": MFG_PERMS,
    "open_sos": SALES_PERMS,
    "active_samples": ("sample_request.view",),
}


def can(user: User, *codes: str) -> bool:
    return any(user_has_permission(user, c) for c in codes)


def visible_kpis(user: User, kpis: dict) -> dict:
    return {k: v for k, v in kpis.items() if k not in KPI_PERMS or can(user, *KPI_PERMS[k])}

@router.get("/kpis")
def get_dashboard_kpis(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    # You can choose to refresh if data is old, or just return cache
    return visible_kpis(current_user, kpi_service.get_all_cached_kpis(db))

@router.get("/summary")
async def get_dashboard_summary(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    """Server-side computation of the dashboard's heavy aggregates.

    Replaces the previous frontend approach of shipping the entire stock-balance
    table and all sales orders to the browser. Uses SQL aggregation throughout.
    """
    see_stock = can(current_user, *STOCK_PERMS)
    see_sales = can(current_user, *SALES_PERMS)
    see_mfg = can(current_user, *MFG_PERMS)
    out: dict = {}

    # --- Warehouse distribution: sum qty per location (qty > 0 only), grouped by
    #     the location's parent warehouse (spots roll up to their warehouse) ---
    Warehouse = aliased(Location)
    wd_result = await db.execute(
        select(
            StockBalance.location_id,
            Location.name,
            Location.parent_id,
            Warehouse.name.label("warehouse_name"),
            func.sum(StockBalance.qty).label("total_qty"),
        )
        .join(Location, Location.id == StockBalance.location_id)
        .outerjoin(Warehouse, Warehouse.id == Location.parent_id)
        .group_by(StockBalance.location_id, Location.name, Location.parent_id, Warehouse.name)
        .having(func.sum(StockBalance.qty) > 0)
        .order_by(func.sum(StockBalance.qty).desc())
    )
    warehouse_distribution = [
        {
            "location_id": str(row.location_id),
            "location_name": row.name,
            # keys kept for the dashboard's grouped display; now carry the parent warehouse
            "location_category_id": str(row.parent_id) if row.parent_id else None,
            "location_category_name": row.warehouse_name or "No Warehouse",
            "total_qty": float(row.total_qty or 0),
        }
        for row in wd_result.all()
    ]

    # --- Low stock items: items WITH a StockBalance row whose summed qty is
    #     below the item's reorder point (Item.min_stock_level, default 10).
    #     Ordered most-deficient first. ---
    ls_result = await db.execute(
        select(
            StockBalance.item_id,
            Item.name,
            Item.code,
            kpi_service.REORDER_POINT.label("min_level"),
            func.sum(StockBalance.qty).label("total_qty"),
        )
        .join(Item, Item.id == StockBalance.item_id)
        .group_by(StockBalance.item_id, Item.name, Item.code, Item.min_stock_level)
        .having(kpi_service.IS_LOW_STOCK)
        .order_by((func.sum(StockBalance.qty) - kpi_service.REORDER_POINT).asc())
        .limit(10)
    )
    low_stock_items = [
        {
            "item_id": str(row.item_id),
            "item_name": row.name,
            "item_code": row.code,
            "min_level": float(row.min_level or 0),
            "total_qty": float(row.total_qty or 0),
        }
        for row in ls_result.all()
    ]

    # --- Recent movements: last 5 ledger rows, resolve item + location names ---
    rm_result = await db.execute(
        select(
            StockLedger.item_id,
            StockLedger.qty_change,
            StockLedger.created_at,
            Item.name.label("item_name"),
            Location.name.label("location_name"),
        )
        .outerjoin(Item, Item.id == StockLedger.item_id)
        .outerjoin(Location, Location.id == StockLedger.location_id)
        .order_by(StockLedger.created_at.desc())
        .limit(5)
    )
    recent_movements = [
        {
            "item_id": str(row.item_id),
            "item_name": row.item_name or str(row.item_id),
            "location_name": row.location_name or "",
            "qty_change": float(row.qty_change or 0),
            "created_at": row.created_at.isoformat() if row.created_at else None,
        }
        for row in rm_result.all()
    ]

    # --- Sales orders: readiness over every open SO ---
    # Same basis as so_fulfilment_service.derive_status: a
    # line is covered by cartons dispatched + packed and still in stock, in the
    # item's stock UoM. Raw on-hand would count bulk nobody has packed yet.
    open_sos = (await db.execute(
        select(SalesOrder)
        .options(selectinload(SalesOrder.lines))
        .where(SalesOrder.status.in_(OPEN_SO_STATUSES))
    )).scalars().unique().all()
    open_so_count = len(open_sos)

    line_ids = [line.id for so in open_sos for line in so.lines]
    ordered_base = await so_fulfilment_service.ordered_base_map(db, line_ids)
    fulfilment = await so_fulfilment_service.fulfilment_map(db, [so.id for so in open_sos])

    ready_so_count = 0
    short_so_count = 0
    short_orders: list = []
    for so in open_sos:
        if not so.lines:
            continue
        short_lines = 0
        for line in so.lines:
            needed = ordered_base.get(str(line.id))
            got = fulfilment.get(str(line.id), {})
            covered = float(got.get("dispatched") or 0) + float(got.get("packed_available") or 0)
            # Unknown requirement counts as short: an unmeasurable line is not
            # evidence the order is ready to ship.
            if needed is None or covered < needed - so_fulfilment_service.EPS:
                short_lines += 1
        if short_lines == 0:
            ready_so_count += 1
        else:
            short_so_count += 1
            if len(short_orders) < 5:
                short_orders.append({
                    "code": so.po_number,
                    "short_lines": short_lines,
                    "total_lines": len(so.lines),
                })

    delivery_readiness = (ready_so_count / open_so_count * 100) if open_so_count > 0 else 100.0

    # --- Production yield: over ManufacturingOrder (same model as active_wo/pending_wo) ---
    py_result = await db.execute(
        select(ManufacturingOrder.status, ManufacturingOrder.qty)
        .where(ManufacturingOrder.status.in_(["COMPLETED", "DELIVERED", "IN_PROGRESS"]))
    )
    completed_qty = 0.0
    total_started_qty = 0.0
    for row in py_result.all():
        q = float(row.qty or 0)
        total_started_qty += q
        # DELIVERED = planned qty met (order simply not closed yet) — counts as yield.
        if row.status in ("COMPLETED", "DELIVERED"):
            completed_qty += q
    production_yield = (completed_qty / total_started_qty * 100) if total_started_qty > 0 else 100.0

    if see_stock:
        out.update({
            "warehouse_distribution": warehouse_distribution,
            "low_stock_items": low_stock_items,
            "recent_movements": recent_movements,
        })
    if see_sales:
        out.update({
            "open_so_count": open_so_count,
            "ready_so_count": ready_so_count,
            "short_so_count": short_so_count,
            "delivery_readiness": float(delivery_readiness),
            "short_orders": short_orders,
        })
    if see_mfg:
        out["production_yield"] = float(production_yield)
    return out


async def _work_center_tree(db: AsyncSession):
    """Every work center, plus `type_of(wc)` → its TYPE ancestor (or None). In
    memory rather than the recursive CTE: the floor and flow both want the whole
    tree anyway, and a machine may sit one or two levels under its TYPE."""
    from app.models.routing import WorkCenter
    wcs = (await db.execute(select(
        WorkCenter.id, WorkCenter.code, WorkCenter.name, WorkCenter.center_type,
        WorkCenter.node_type, WorkCenter.parent_id, WorkCenter.output_location_id,
    ))).all()
    by_id = {w.id: w for w in wcs}

    def type_of(w):
        seen = set()
        while w is not None and (w.node_type or "").upper() != "TYPE" and w.id not in seen:
            seen.add(w.id)
            w = by_id.get(w.parent_id)
        return w if w is not None and (w.node_type or "").upper() == "TYPE" else None

    return wcs, type_of


async def _types_with_machines(db: AsyncSession, wcs, type_of) -> list[dict]:
    """Every TYPE that has machines, each machine flagged `running`: something is
    actually being worked on it — an IN_PROGRESS work order, a RUNNING loom run,
    an IN_PROGRESS dyeing/setting run (their machine is the WO's) or an
    IN_PROGRESS packing order."""
    from app.models.work_order import WorkOrder
    from app.models.weaving import WeavingRun
    from app.models.dyeing_setting import DyeingRun, SettingRun
    from app.models.packing import PackingOrder

    running = set()
    for q in (
        select(WorkOrder.work_center_id).where(WorkOrder.status == "IN_PROGRESS"),
        select(WeavingRun.work_center_id).where(WeavingRun.status == "RUNNING"),
        select(WorkOrder.work_center_id).join(DyeingRun, DyeingRun.work_order_id == WorkOrder.id)
            .where(DyeingRun.status == "IN_PROGRESS"),
        select(WorkOrder.work_center_id).join(SettingRun, SettingRun.work_order_id == WorkOrder.id)
            .where(SettingRun.status == "IN_PROGRESS"),
        select(PackingOrder.work_center_id).where(PackingOrder.status == "IN_PROGRESS"),
    ):
        running.update(r for r in (await db.execute(q.distinct())).scalars() if r)

    types: dict = {}
    for w in sorted(wcs, key=lambda w: w.code):
        if (w.node_type or "").upper() != "MACHINE":
            continue
        t = type_of(w)
        if t is None:
            continue
        types.setdefault(t.id, {
            "id": str(t.id), "code": t.code, "name": t.name, "center_type": t.center_type, "machines": [],
        })["machines"].append({"id": str(w.id), "code": w.code, "running": w.id in running})
    return sorted(types.values(), key=lambda t: t["code"])


def _bom_line_centers():
    """(line id, component, its step's work center, its BOM's) for every active BOM line."""
    from app.models.bom import BOM, BOMLine, BOMOperation
    return (
        select(BOMLine.id, BOMLine.item_id, BOMOperation.work_center_id, BOM.work_center_id)
        .join(BOM, BOM.id == BOMLine.bom_id)
        .outerjoin(BOMOperation, BOMOperation.id == BOMLine.bom_operation_id)
        .where(BOM.active)
    )


async def _made_at(db: AsyncSession, type_id) -> dict:
    """item -> the stations whose active BOMs make it."""
    from app.models.bom import BOM
    made_at: dict = {}
    for item_id, wc in (await db.execute(
        select(BOM.item_id, BOM.work_center_id).where(BOM.active, BOM.work_center_id.isnot(None))
    )).all():
        made_at.setdefault(item_id, set()).add(type_id(wc))
    return made_at


def _routes(rows, made_at: dict, type_id):
    """(key, (from station, to station)) for each (key, component, step center, BOM
    center): from where the component is made to where it is consumed."""
    for key, item_id, line_wc, bom_wc in rows:
        dst = type_id(line_wc or bom_wc) if (line_wc or bom_wc) else None
        for src in made_at.get(item_id, ()):
            if src is not None and dst is not None and src != dst:
                yield key, (src, dst)


@router.get("/flow")
async def get_flow(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    """The mill as a flow of stations, for the dashboard's landing canvas.

    `stations`: every TYPE with machines — machines running/total and its open
    work counted per Work Queue verdict (`counts`, empty for a station outside the
    caller's role scope or without work-order view), of which `late` are past their
    planned date and not started (the queue's own `is_overdue`).
    `links`: which station feeds which, read from active BOMs (a component made
    by a BOM at A, consumed by a BOM step at B), with how many BOM lines say so —
    the layout follows the client's real routes instead of a hard-coded line — and
    how many open `orders` take that route now.
    `orders` / `dispatch`: the two bookends, counts only.
    """
    from app.models.bom import BOM, BOMOperation
    from app.models.shipment import Shipment
    from app.models.packing import PackingOrder
    from app.services import work_queue_service
    from collections import Counter

    out: dict = {"stations": [], "links": [], "orders": None, "dispatch": None}

    if can(current_user, *MFG_PERMS):
        wcs, type_of = await _work_center_tree(db)
        by_id = {w.id: w for w in wcs}

        def type_id(wc_id):
            t = type_of(by_id.get(wc_id))
            return t.id if t is not None else None

        stations = await _types_with_machines(db, wcs, type_of)

        if can(current_user, "work_order.view", "manufacturing_order.view"):
            rows, _ = await work_queue_service.build_queue(db)
            counts: dict = {}
            late: Counter = Counter()
            for r, wc in zip(rows, await work_queue_service.row_work_centers(db, rows)):
                t = type_id(wc) if wc else None
                if t is not None:
                    counts.setdefault(str(t), Counter())[r["verdict"]] += 1
                    late[str(t)] += r["is_overdue"]
            for s in stations:
                in_scope = wo_scope_ok(current_user, s["center_type"])
                s["counts"] = dict(counts.get(s["id"], {})) if in_scope else {}
                s["late"] = late[s["id"]] if in_scope else 0

        made_at = await _made_at(db, type_id)
        links = Counter(route for _, route in _routes(
            (await db.execute(_bom_line_centers())).all(), made_at, type_id))
        # Same rule over what open orders still have to make, each order once per route.
        orders = Counter(route for _, route in set(_routes((await db.execute(
            select(MOPlannedComponent.mo_id, MOPlannedComponent.item_id, BOMOperation.work_center_id, BOM.work_center_id)
            .join(ManufacturingOrder, ManufacturingOrder.id == MOPlannedComponent.mo_id)
            .join(BOM, BOM.id == ManufacturingOrder.bom_id)
            .outerjoin(BOMOperation, BOMOperation.id == MOPlannedComponent.bom_operation_id)
            .where(ManufacturingOrder.status.in_(work_queue_service.QUEUE_STATUSES))
        )).all(), made_at, type_id)))
        out["stations"] = stations
        # A link to a TYPE with no machines has no card to point at.
        on_canvas = {s["id"] for s in stations}
        out["links"] = [
            {"from": str(a), "to": str(b), "weight": n, "orders": orders[(a, b)]} for (a, b), n in links.items()
            if str(a) in on_canvas and str(b) in on_canvas
        ]

        out["dispatch"] = {
            "packing_open": (await db.execute(select(func.count()).select_from(PackingOrder)
                .where(PackingOrder.status.in_(("PENDING", "IN_PROGRESS"))))).scalar_one(),
            "shipments_staged": (await db.execute(select(func.count()).select_from(Shipment)
                .where(Shipment.status.in_(("STAGED", "VERIFIED"))))).scalar_one(),
        }

    if can(current_user, *SALES_PERMS):
        today = datetime.combine(plant_today(), time.min)
        late = select(SalesOrderLine.id).where(
            SalesOrderLine.sales_order_id == SalesOrder.id, SalesOrderLine.due_date < today,
        ).exists()
        by_status = dict((await db.execute(
            select(SalesOrder.status, func.count()).where(SalesOrder.status.in_(OPEN_SO_STATUSES))
            .group_by(SalesOrder.status)
        )).all())
        out["orders"] = {
            "open": sum(by_status.values()),
            "ready": by_status.get("READY", 0),
            "late": (await db.execute(select(func.count()).select_from(SalesOrder).where(
                SalesOrder.status.in_(("PENDING", "PARTIAL")), late,
            ))).scalar_one(),
        }

    return out


@router.get("/flow/link")
async def get_flow_link(
    src: uuid.UUID,
    dst: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission(*MFG_PERMS)),
):
    """The BOM lines behind one arrow of the flow: a component made at `src`,
    consumed by a BOM at `dst`. As many as the link's `weight`."""
    from app.models.bom import BOM, BOMLine

    wcs, type_of = await _work_center_tree(db)
    by_id = {w.id: w for w in wcs}

    def type_id(wc_id):
        t = type_of(by_id.get(wc_id))
        return t.id if t is not None else None

    rows = (await db.execute(_bom_line_centers())).all()
    line_ids = [key for key, route in _routes(rows, await _made_at(db, type_id), type_id) if route == (src, dst)]
    product = aliased(Item)
    found = (await db.execute(
        select(Item.code, Item.name, BOM.code, product.code, product.name)
        .select_from(BOMLine)
        .join(BOM, BOM.id == BOMLine.bom_id)
        .join(Item, Item.id == BOMLine.item_id)
        .join(product, product.id == BOM.item_id)
        .where(BOMLine.id.in_(line_ids))
        .order_by(BOM.code, Item.code)
    )).all() if line_ids else []
    keys = ("item_code", "item_name", "bom_code", "product_code", "product_name")
    return {"lines": [dict(zip(keys, r)) for r in found]}
