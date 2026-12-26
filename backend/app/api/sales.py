from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_, nullslast, text, cast, String, delete as sa_delete, update as sa_update
from sqlalchemy.orm import selectinload, joinedload
from sqlalchemy.exc import IntegrityError
from app.db.session import get_async_db
from app.schemas import (
    SalesOrderCreate, SalesOrderUpdate, SalesOrderResponse, PaginatedSalesOrderResponse,
    SOPRCoverageEntry, SOPRCoverageResponse,
    StockReservationResponse, SOReservationSummary,
    SOAllocationLine, SOAllocateRequest, SOAllocCarton,
)
from app.models.sales import SalesOrder, SalesOrderLine, sales_order_line_values
from app.models.attribute import Attribute, AttributeValue
from app.models.bom import BOM, BOMSize
from app.models.size import Size
from sqlalchemy.orm import aliased
from app.models.color import Color
from app.models.production_run import ProductionRun, PRBomEntry
from app.models.manufacturing import ManufacturingOrder, MOCompletion, MODependency
from app.models.work_order import WorkOrder
from app.models.routing import WorkCenter
from app.models.batch import Batch
from app.models.location import Location
from app.models.stock_balance import StockBalance
from app.models.packing import PackingOrder
from app.models.pick_list import PickList
from app.models.shipment import Shipment
from app.models.reservation import StockReservation
from app.models.item import Item as ItemModel
from app.api.auth import get_current_user, require_permission, require_any_permission, user_has_permission
from app.models.auth import User
from app.services import audit_service, kpi_service, mo_variant_service, netting_service, packing_service, so_fulfilment_service, stock_service
from app.core.ws_manager import manager
from app.core.pagination import PageParams, PageWindow
from typing import Optional
from datetime import datetime
import uuid

router = APIRouter(prefix="/sales-orders", tags=["sales"])

LineSize = aliased(Size)


def _line_opts():
    """Eager-load options shared by every SO fetch that serializes lines."""
    return (
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.attribute_values),
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.item),
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.color),
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.labdip_item),
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.bom_size).selectinload(BOMSize.size),
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.size),
        selectinload(SalesOrder.lines).selectinload(SalesOrderLine.bom)
        .selectinload(BOM.sizes).selectinload(BOMSize.size),
    )


async def _populate_fulfilment(db: AsyncSession, orders: list) -> None:
    """Attach derived fulfilment numbers to every line of these orders.

    One batched aggregate for the whole set — see so_fulfilment_service. The
    fields must be declared on SalesOrderLineResponse or response_model drops
    them silently.
    """
    if not orders:
        return
    fulfilment = await so_fulfilment_service.fulfilment_map(db, [o.id for o in orders])
    for so in orders:
        for line in so.lines:
            f = fulfilment.get(str(line.id)) or {}
            line.qty_made = f.get("made", 0.0)
            line.qty_packed = f.get("packed", 0.0)
            line.qty_packed_available = f.get("packed_available", 0.0)
            line.qty_dispatched = f.get("dispatched", 0.0)
            # The denominator the four above are measured against, in their own
            # unit. `line.qty` is in yards and must never be the divisor — see
            # so_fulfilment_service.ordered_qty_in_stock_uom. None = undrawable.
            line.qty_ordered_base = f.get("ordered_base")
            line.base_uom = f.get("base_uom", "")
            # The same four in the line's alt selling unit — what the customer
            # ordered in, and what the fulfilment bar draws. Null when the line
            # has none; the bar then falls back to the base pair.
            line.qty_ordered_alt = f.get("ordered_alt")
            line.alt_uom = f.get("alt_uom", "")
            line.qty_made_alt = f.get("made_alt")
            line.qty_packed_alt = f.get("packed_alt")
            line.qty_packed_available_alt = f.get("packed_available_alt")
            line.qty_dispatched_alt = f.get("dispatched_alt")
            line.dispatch_by_shipment = f.get("by_shipment", {})
            line.qty_allocated = f.get("allocated", 0.0)


async def _populate_mo_progress(db: AsyncSession, orders: list) -> None:
    """Attach work-order step progress of the MOs behind every line.

    List endpoint only — this is the one caller that needs the work-order join, so
    the recompute paths (every MO completion, packing, dispatch) don't pay for it.
    `mo_progress` must be declared on SalesOrderLineResponse or response_model
    drops it silently. Lines with no MO are left None, not zeroed: "not planned
    yet" and "planned but 0% done" are different answers on the shop floor.
    """
    if not orders:
        return
    progress = await so_fulfilment_service.mo_progress_map(db, [o.id for o in orders])
    for so in orders:
        for line in so.lines:
            line.mo_progress = progress.get(str(line.id))


def _populate_line(line: SalesOrderLine) -> None:
    """Fill response-only fields on a SO line from its eager-loaded relations."""
    line.attribute_value_ids = [v.id for v in line.attribute_values]
    if line.item:
        line.item_name = line.item.name
        line.item_code = line.item.code
    if line.color:
        line.color_code = line.color.code
        line.color_name = line.color.name
        line.color_hex = line.color.hex
    # Pending shade: surface the linked lab dip item's current status (PENDING/
    # IN_PROGRESS/APPROVED/REJECTED). Shown until an approved color_id backfills.
    if line.labdip_item is not None:
        line.labdip_status = line.labdip_item.status
    # Display size: the generic pick first, the legacy BOMSize pointer only for
    # rows written before the decoupling. Never written back onto the line.
    line.size_display = (
        (line.size.name if line.size is not None else None)
        or line.size_label
        or (
            (line.bom_size.size_name or line.bom_size.label)
            if line.bom_size is not None else None
        )
    )
    line.size_measurement = line_size_measurement(line, line.size_display)


def line_size_measurement(line: SalesOrderLine, size_name: str | None) -> str | None:
    """The line's size measurement — only once one BOM owns the line.

    A size is a name until a recipe is chosen: two BOMs can call M 60 cm and
    67 cm, so a BOM-less line honestly has no measurement. The legacy BOMSize
    pointer is a measured row on its own. Needs `bom.sizes` + `bom_size` loaded.
    """
    token = (size_name or "").strip().lower()
    if line.bom is not None and token:
        for bs in line.bom.sizes:
            if (bs.size_name or bs.label or "").strip().lower() == token:
                return stock_service.size_measurement(bs)
    return stock_service.size_measurement(line.bom_size)


async def _populate_production_runs(db: AsyncSession, orders: list) -> None:
    """Attach the PR code chips (id + code) for each order in this page.

    One grouped query scoped to the page's SO ids. The SO list page previously got
    these by client-side `.filter()` over a *windowed* `/production-runs?limit=50`
    fetch, which silently dropped the chip (and the lineage button) for any SO whose
    PR fell outside the newest 50 PRs — the "lookup feed vs list window" trap. It
    also cost a 115 kB / 2.7 s request to render three fields. Scoping the query to
    the SO ids already on screen is both correct and free.

    `production_runs` must be declared on SalesOrderResponse or response_model drops
    it silently.
    """
    if not orders:
        return
    by_so: dict[str, list] = {}
    for pr_id, code, so_id in (
        await db.execute(
            select(ProductionRun.id, ProductionRun.code, ProductionRun.sales_order_id)
            .filter(ProductionRun.sales_order_id.in_([o.id for o in orders]))
            .order_by(ProductionRun.created_at)
        )
    ).all():
        by_so.setdefault(str(so_id), []).append({"id": pr_id, "code": code})
    for so in orders:
        so.production_runs = by_so.get(str(so.id), [])


async def _populate_shipments(db: AsyncSession, orders: list) -> None:
    """Attach the dispatched shipment codes (SHP-…) that carried each order's goods.

    A shipment reaches an SO only through its pick lists, so one shipment shows
    once per SO however many of its pick lists belong to it. `shipments` must be
    declared on SalesOrderResponse or response_model drops it silently.
    """
    if not orders:
        return
    by_so: dict[str, list] = {}
    for so_id, code in (
        await db.execute(
            select(PickList.sales_order_id, Shipment.code)
            .join(Shipment, PickList.shipment_id == Shipment.id)
            .filter(
                PickList.sales_order_id.in_([o.id for o in orders]),
                Shipment.status == "DISPATCHED",
            )
            .distinct()
            .order_by(Shipment.code)
        )
    ).all():
        by_so.setdefault(str(so_id), []).append(code)
    for so in orders:
        so.shipments = by_so.get(str(so.id), [])


async def _populate_reserved(db: AsyncSession, orders: list) -> None:
    """Attach `reserved_qty` — on-hand FG this order holds, from PR netting or
    "Allocate from stock" — plus the same hold in each line's alt unit.

    Needed on the list, not just behind a click: an order whose PR covered
    everything from stock has a PR chip and no MOs at all, which reads as a
    failed run unless the row can say "700 came from stock". One grouped query
    scoped to the page's SO ids, same shape as `_populate_production_runs`.

    Alt counts follow so_fulfilment_service: an allocated carton's own
    `Batch.alt_qty`, never divided out of its kilos; a PR hold (no carton) goes
    through its line's ordered pair. Runs after `_populate_fulfilment`, which
    puts that pair on the lines.

    Must be declared on SalesOrderResponse or response_model drops it silently.
    """
    if not orders:
        return
    rows = (
        await db.execute(
            select(
                StockReservation.sales_order_id,
                StockReservation.sales_order_line_id,
                StockReservation.item_id,
                StockReservation.variant_key,
                StockReservation.bom_size_id,
                StockReservation.qty,
                StockReservation.qty_released,
                StockReservation.color_id,
                Batch.alt_qty,
                func.coalesce(Batch.alt_uom, PackingOrder.uom2).label("c_uom"),
                PackingOrder.uom2_factor.label("c_factor"),
                PackingOrder.uom2_length_uom.label("c_len"),
            )
            .outerjoin(Batch, Batch.id == StockReservation.batch_id)
            .outerjoin(PackingOrder, PackingOrder.id == Batch.packing_order_id)
            .filter(
                StockReservation.sales_order_id.in_([o.id for o in orders]),
                StockReservation.status == "ACTIVE",
            )
        )
    ).all()
    by_so: dict[str, list] = {}
    for r in rows:
        by_so.setdefault(str(r.sales_order_id), []).append(r)
    length_uom = await packing_service.alt_length_uoms(db)
    # A PR hold carries the chosen BOM's own BOMSize id; a line ordered with the
    # recipe deferred states only a generic size. Fold both to the size name, the
    # same match MO pegging uses, or every sized hold misses its line.
    line_rows = await so_fulfilment_service._line_rows(db, [o.id for o in orders])
    row_by_line = {r[0]: r for r in line_rows}
    line_token, bom_size_token = await so_fulfilment_service._size_tokenizer(
        db, line_rows, [r.bom_size_id for r in rows])

    def _line_for(so, r):
        if r.sales_order_line_id:
            return next((l for l in so.lines if l.id == r.sales_order_line_id), None)
        # A PR hold is keyed on the BOM's attributes, which need not equal the
        # line's (a combo the BOM doesn't carry), so item + colour + size picks
        # the candidates and an exact key only breaks ties.
        cands = [l for l in so.lines
                 if l.item_id == r.item_id
                 and str(l.color_id or "") == str(r.color_id or "")
                 and (r.bom_size_id is None or (l.id in row_by_line and so_fulfilment_service._size_matches(
                     row_by_line[l.id], line_token, r.bom_size_id, bom_size_token(r.bom_size_id))))]
        exact = next((l for l in cands
                      if stock_service._generate_variant_key([str(v.id) for v in l.attribute_values], l.color_id) == r.variant_key), None)
        return exact or (cands[0] if cands else None)

    for so in orders:
        held_total, uom, alt, alt_ok = 0.0, "", {}, True
        for r in by_so.get(str(so.id), []):
            qty = float(r.qty or 0)
            held = qty - float(r.qty_released or 0)
            if held <= 0:
                continue
            held_total += held
            # ponytail: first matching line; two SO lines of the same item, colour
            # and size share one conversion pair anyway.
            line = _line_for(so, r)
            if line is None:
                alt_ok = False
                continue
            uom = uom or getattr(line, "base_uom", "") or ""
            if not getattr(line, "alt_uom", ""):
                alt_ok = False
                continue
            if r.alt_qty is not None and qty > 0:
                # The carton's own count, restated in the line's unit (a Gross box
                # held for a Pic line is 4 Pic, not "1"); None if nothing bridges them.
                n = packing_service.alt_in_line_unit(
                    r.alt_qty, (r.c_uom, r.c_factor, r.c_len),
                    (line.uom2, line.uom2_factor, length_uom(line.uom2, line.uom2_factor)))
                n = None if n is None else n * held / qty
            else:
                n = so_fulfilment_service._to_alt(held, line.qty_ordered_base, line.qty_ordered_alt)
            if n is None:
                alt_ok = False
                continue
            alt[line.alt_uom] = alt.get(line.alt_uom, 0.0) + n
        so.reserved_qty = held_total
        so.reserved_uom = uom
        so.reserved_alt = {k: round(v, 2) for k, v in alt.items()} if alt_ok else {}


async def _populate_variant_attrs(db: AsyncSession, orders: list) -> None:
    """Attach variant_attributes (combo, and anything else riding attribute_values)
    to every line, same shape as Batch.variant_attributes (see api/batches.py) so
    a picker can label an SO line the same way it labels a lot. AttributeValue
    doesn't carry its parent Attribute's name/system_role without a join, hence
    one batched lookup for the whole page rather than a relationship walk.
    """
    value_ids = {v.id for so in orders for line in so.lines for v in line.attribute_values}
    if not value_ids:
        return
    rows = (await db.execute(
        select(AttributeValue.id, Attribute.name, Attribute.system_role, AttributeValue.value, AttributeValue.hex)
        .join(Attribute, Attribute.id == AttributeValue.attribute_id)
        .filter(AttributeValue.id.in_(value_ids))
    )).all()
    by_id = {vid: {"name": name, "system_role": role, "value": value, "hex": hex_code}
             for vid, name, role, value, hex_code in rows}
    for so in orders:
        for line in so.lines:
            attrs = [by_id[v.id] for v in line.attribute_values if v.id in by_id]
            if attrs:
                line.variant_attributes = attrs

@router.post("", response_model=SalesOrderResponse)
async def create_sales_order(payload: SalesOrderCreate, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_permission('sales_order.create'))):
    try:
        # Check duplicate PO
        result = await db.execute(select(SalesOrder).filter(SalesOrder.po_number == payload.po_number))
        if result.scalars().first():
            raise HTTPException(status_code=400, detail=f"PO Number '{payload.po_number}' already exists")

        so = SalesOrder(
            po_number=payload.po_number,
            customer_po_ref=payload.customer_po_ref,
            customer_name=payload.customer_name,
            order_date=payload.order_date or datetime.utcnow()
        )
        db.add(so)
        await db.flush() # Get ID

        for line in payload.lines:
            db_line = SalesOrderLine(
                sales_order_id=so.id,
                item_id=line.item_id,
                qty=line.qty,
                due_date=line.due_date,
                internal_confirmation_date=line.internal_confirmation_date,
                ket_stock=line.ket_stock,
                qty_kg=line.qty_kg,
                qty2=line.qty2,
                uom2=line.uom2,
                uom2_factor=line.uom2_factor,
                bom_id=line.bom_id,
                bom_size_id=line.bom_size_id,
                size_id=line.size_id,
                size_label=line.size_label,
                color_id=line.color_id,
                labdip_variant_code=line.labdip_variant_code,
                labdip_item_id=line.labdip_item_id,
                no_color_swatch=line.no_color_swatch,
            )
            if line.attribute_value_ids:
                attr_result = await db.execute(select(AttributeValue).filter(AttributeValue.id.in_(line.attribute_value_ids)))
                db_line.attribute_values = attr_result.scalars().all()
            db.add(db_line)

        await db.commit()
    except HTTPException:
        raise
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=400, detail="Database integrity error (duplicate reference or invalid ID)")
    except Exception as e:
        await db.rollback()
        raise HTTPException(status_code=500, detail=str(e))
    
    # Refresh with eager loading
    final_result = await db.execute(
        select(SalesOrder)
        .options(*_line_opts())
        .filter(SalesOrder.id == so.id)
    )
    so_refreshed = final_result.scalars().first()

    for line in so_refreshed.lines:
        _populate_line(line)
    await _populate_fulfilment(db, [so_refreshed])
    await _populate_variant_attrs(db, [so_refreshed])

    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="CREATE",
        entity_type="SalesOrder",
        entity_id=str(so_refreshed.id),
        details=f"Created SO {so_refreshed.po_number}"
    )

    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return so_refreshed

# Sortable columns the SO list header exposes, keyed by the client's column key.
# Sorting has to happen here, in the same statement as the window: the list is
# paginated, so ordering one page in the browser only rearranges the 50 rows the
# server already chose and page 1 keeps showing the wrong rows.
_SO_SORT_MAP = {
    "po": SalesOrder.po_number,
    "customer": SalesOrder.customer_name,
    "date": SalesOrder.order_date,
    "status": SalesOrder.status,
}


def _so_ids_by_mo_code(like: str):
    """SO ids whose `mo_progress` shows a code matching `like`.

    The same set `so_fulfilment_service.mo_progress_map` draws: root MOs
    (`_root_mo_filter`) on the order, their work-order steps, and every component
    MO reached down `mo_dependencies` at any depth. Walked upward here — from the
    matching MOs to the roots that depend on them — so one recursive CTE answers
    it; UNION (not UNION ALL) makes a cyclic peg terminate.
    """
    hits = select(ManufacturingOrder.id.label("id")).where(ManufacturingOrder.code.ilike(like))
    up = hits.cte("mo_code_hits", recursive=True)
    up = up.union(
        select(MODependency.dependent_mo_id).join(up, MODependency.required_mo_id == up.c.id)
    )
    wo_hit = (
        select(WorkOrder.id)
        .where(
            WorkOrder.manufacturing_order_id == ManufacturingOrder.id,
            WorkOrder.status != "CANCELLED",  # `_mo_progress_node` drops them from steps
            WorkOrder.code.ilike(like),
        )
        .exists()
    )
    return select(ManufacturingOrder.sales_order_id).where(
        *so_fulfilment_service._root_mo_filter(),
        or_(ManufacturingOrder.id.in_(select(up.c.id)), wo_hit),
    )


@router.get("", response_model=PaginatedSalesOrderResponse)
async def get_sales_orders(
    status: Optional[str] = None,
    search: Optional[str] = None,
    customer: Optional[str] = None,
    sort_by: Optional[str] = Query(None, description=" | ".join(_SO_SORT_MAP)),
    sort_dir: str = Query("asc", description="asc | desc"),
    window: PageWindow = Depends(PageParams()),
    db: AsyncSession = Depends(get_async_db),
    # packing_order.create/edit: New Packing Order picks the sales order it packs for.
    current_user: User = Depends(require_any_permission(
        "sales_order.view", "sales_order.create_pr", "production_run.view", "production_run.create",
        "packing_order.create", "packing_order.edit")),
):
    query = select(SalesOrder).options(*_line_opts())
    count_query = select(func.count(SalesOrder.id))

    if status:
        # comma-separated so callers that only need packable orders (e.g. Packing's
        # SO picker) can scope to a few statuses instead of pulling every SO ever
        # placed, which otherwise fetches unbounded and grows with order history.
        statuses = [s.strip() for s in status.split(",") if s.strip()]
        cond = SalesOrder.status.in_(statuses) if len(statuses) > 1 else SalesOrder.status == statuses[0]
        query = query.filter(cond)
        count_query = count_query.filter(cond)
    if search:
        like = f"%{search}%"
        has_item = (
            select(SalesOrderLine.id)
            .join(ItemModel, ItemModel.id == SalesOrderLine.item_id)
            .where(
                SalesOrderLine.sales_order_id == SalesOrder.id,
                or_(ItemModel.code.ilike(like), ItemModel.name.ilike(like)),
            )
            .exists()
        )
        has_line = (
            select(SalesOrderLine.id)
            .outerjoin(Color, Color.id == SalesOrderLine.color_id)
            .where(
                SalesOrderLine.sales_order_id == SalesOrder.id,
                or_(Color.code.ilike(like), SalesOrderLine.labdip_variant_code.ilike(like)),
            )
            .exists()
        )
        has_pr = (
            select(ProductionRun.id)
            .where(ProductionRun.sales_order_id == SalesOrder.id, ProductionRun.code.ilike(like))
            .exists()
        )
        # The SHP- chips on the row, and the pick lists behind them: a scanned
        # shipment code must find the order it carried.
        has_shipment = (
            select(PickList.id)
            .outerjoin(Shipment, Shipment.id == PickList.shipment_id)
            .where(
                PickList.sales_order_id == SalesOrder.id,
                or_(PickList.code.ilike(like), Shipment.code.ilike(like)),
            )
            .exists()
        )
        cond = or_(
            SalesOrder.po_number.ilike(like), SalesOrder.customer_po_ref.ilike(like),
            has_item, has_line, has_pr, has_shipment, SalesOrder.id.in_(_so_ids_by_mo_code(like)),
        )
        query = query.filter(cond)
        count_query = count_query.filter(cond)
    if customer:
        cond = SalesOrder.customer_name.ilike(f"%{customer}%")
        query = query.filter(cond)
        count_query = count_query.filter(cond)

    total = (await db.execute(count_query)).scalar() or 0

    sort_col = _SO_SORT_MAP.get(sort_by or "")
    if sort_col is not None:
        descending = (sort_dir or "").lower().startswith("d")
        order = [nullslast(sort_col.desc() if descending else sort_col.asc())]
    else:
        order = [SalesOrder.created_at.desc()]
    # Deterministic tiebreak: without it OFFSET/LIMIT can repeat or skip rows between
    # pages whenever the sort key ties (every row of one status, same order date, …).
    order.append(SalesOrder.id.asc())

    # `size=0` (or legacy `limit=0`) means "no cap" — the table-print export needs
    # every row matching the active filter, not just the page on screen.
    result = await db.execute(window.apply(query.order_by(*order)))
    orders = result.scalars().all()

    for so in orders:
        for line in so.lines:
            _populate_line(line)
    await _populate_fulfilment(db, list(orders))
    await _populate_variant_attrs(db, list(orders))
    await _populate_production_runs(db, list(orders))
    await _populate_shipments(db, list(orders))
    await _populate_reserved(db, list(orders))
    await _populate_mo_progress(db, list(orders))

    # Unfiltered, all-time counts for the status-bar summary ("X total / Y
    # pending / Z delivered") — deliberately not scoped to the active filter,
    # same meaning as before pagination existed.
    status_rows = (await db.execute(
        select(SalesOrder.status, func.count(SalesOrder.id)).group_by(SalesOrder.status)
    )).all()
    status_counts = {s: c for s, c in status_rows}

    return window.envelope(orders, total, status_counts=status_counts)


@router.get("/export")
async def export_sales_orders(
    status: Optional[str] = None,
    search: Optional[str] = None,
    customer: Optional[str] = None,
    sort_by: Optional[str] = None,
    sort_dir: str = "asc",
    tz: str = "Asia/Jakarta",
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("sales_order.export")),
):
    """The Sales Orders list as an .xlsx, one row per order line (per shipment,
    for a line shipped more than once) — every order
    matching the screen's filters and sort, not just the page. Reuses the list
    endpoint uncapped so the file can never disagree with the grid."""
    from app.services.xlsx_service import xlsx_response, zone_or_400, local_cell
    zone = zone_or_400(tz)
    data = await get_sales_orders(
        status=status, search=search, customer=customer, sort_by=sort_by, sort_dir=sort_dir,
        window=PageWindow(page=1, size=0, offset=0, limit=None), db=db, current_user=current_user,
    )

    def _variant(line) -> Optional[str]:
        attrs = [a.get("value") for a in (getattr(line, "variant_attributes", None) or [])
                 if a.get("system_role") not in ("color", "labdip_color")]
        return ", ".join(a for a in attrs if a) or None

    def _day(dt):
        return local_cell(dt, zone).date() if dt else None

    def _progress(line) -> list:
        # In the line's alt selling unit when it has one — what the customer ordered
        # in and what the screen's fulfilment bar shows — else the stock unit.
        if getattr(line, "qty_ordered_alt", None) is not None:
            return [line.qty_made_alt, line.qty_packed_alt, line.qty_dispatched_alt, line.alt_uom or None]
        return [getattr(line, "qty_made", None), getattr(line, "qty_packed", None),
                getattr(line, "qty_dispatched", None), getattr(line, "base_uom", None) or None]

    def _shipments(line) -> list:
        # One row per shipment that carried the line, each showing only its own
        # shipped qty in the same unit as the line's progress columns; a line not
        # shipped yet keeps its single row with the shipment cells blank.
        made, packed, shipped, unit = _progress(line)
        ships = sorted((getattr(line, "dispatch_by_shipment", None) or {}).items(),
                       key=lambda kv: (kv[1]["date"] is None, kv[1]["date"] or 0, kv[0] or ""))
        if not ships:
            return [[made, packed, shipped, unit, None, None]]
        in_alt = getattr(line, "qty_ordered_alt", None) is not None
        return [[made, packed, s["dispatched_alt"] if in_alt else s["dispatched"], unit, code, _day(s["date"])]
                for code, s in ships]

    rows = []
    for so in data["items"]:
        for line in so.lines:
            color = " ".join(x for x in (getattr(line, "color_code", None), getattr(line, "color_name", None)) if x) or line.labdip_variant_code
            size = " ".join(x for x in (getattr(line, "size_display", None), getattr(line, "size_measurement", None)) if x)
            for progress in _shipments(line):
                rows.append([
                    _day(so.order_date), so.po_number, so.customer_po_ref, so.customer_name, so.status,
                    line.item_code, line.item_name, color or None, _variant(line), size or None,
                    float(line.qty),
                    float(line.qty_kg) if line.qty_kg is not None else None,
                    float(line.qty2) if line.qty2 is not None else None, line.uom2,
                    _day(line.due_date), _day(line.internal_confirmation_date),
                    *progress,
                    line.ket_stock,
                ])
    return xlsx_response(
        "Sales Orders",
        ["Order Date", "SO Number", "Customer PO Ref", "Customer", "Status", "Item Code", "Item Name",
         "Color", "Variant", "Size", "Qty (Yd)", "Qty (kg)", "Alt Qty", "Alt Unit",
         "Del. Request", "Del. Confirmation", "Made", "Packed", "Shipped", "Made/Packed/Shipped Unit",
         "Shipment No", "Ship Date", "Stock Notes"],
        rows,
        "sales-orders",
    )


@router.get("/{so_id}/reservations", response_model=SOReservationSummary)
async def get_so_reservations(
    so_id: uuid.UUID,
    include_closed: bool = False,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("sales_order.view", "production_run.view")),
):
    """On-hand finished goods this order's Production Run took from stock.

    The covered qty produces no MO, so without this list the SO page shows a PR
    that made nothing and no explanation of where the rest of the order went.
    `total_reserved` is what is still held; dispatched qty has already been drawn
    down by `dispatch_service.release_reservations`.
    """
    q = (
        # Size is joined as a column, not through BOMSize.size — that relationship
        # is lazy and this is an async route (MissingGreenlet on first access).
        select(StockReservation, ItemModel, ProductionRun.code, Color,
               BOMSize, Size.name, SalesOrderLine.size_label, LineSize.name, Batch.batch_number)
        .join(ItemModel, ItemModel.id == StockReservation.item_id)
        .outerjoin(ProductionRun, ProductionRun.id == StockReservation.production_run_id)
        .outerjoin(Color, Color.id == StockReservation.color_id)
        .outerjoin(BOMSize, BOMSize.id == StockReservation.bom_size_id)
        .outerjoin(Size, Size.id == BOMSize.size_id)
        # An allocated-from-stock row names its size on the SO line instead.
        .outerjoin(SalesOrderLine, SalesOrderLine.id == StockReservation.sales_order_line_id)
        .outerjoin(LineSize, LineSize.id == SalesOrderLine.size_id)
        .outerjoin(Batch, Batch.id == StockReservation.batch_id)
        .filter(StockReservation.sales_order_id == so_id)
        .order_by(StockReservation.created_at)
    )
    if not include_closed:
        q = q.filter(StockReservation.status == "ACTIVE")

    rows = (await db.execute(q)).all()
    out: list[StockReservationResponse] = []
    total_reserved = 0.0
    total_released = 0.0
    for r, item, pr_code, color, bom_size, size_name, line_label, line_size, batch_number in rows:
        size_label = bom_size.label if bom_size is not None else None
        remaining = float(r.qty or 0) - float(r.qty_released or 0)
        if r.status == "ACTIVE":
            total_reserved += max(0.0, remaining)
        total_released += float(r.qty_released or 0)
        out.append(StockReservationResponse(
            id=r.id,
            sales_order_id=r.sales_order_id,
            production_run_id=r.production_run_id,
            production_run_code=pr_code,
            sales_order_line_id=r.sales_order_line_id,
            batch_id=r.batch_id,
            batch_number=batch_number,
            item_id=r.item_id,
            item_code=item.code if item else "",
            item_name=item.name if item else "",
            uom=item.uom if item else "",
            variant_key=r.variant_key or "",
            attribute_value_ids=[str(a) for a in (r.attribute_value_ids or [])],
            color_id=r.color_id,
            color_code=color.code if color else None,
            color_name=color.name if color else None,
            # A BOM-sized reservation carries its target and range ("L-72 (70-74)");
            # a line-sized one names a size no recipe has measured yet.
            size_label=(stock_service.join_size(size_label or size_name, stock_service.size_measurement(bom_size))
                        if bom_size is not None else None) or line_size or line_label,
            qty=float(r.qty or 0),
            qty_released=float(r.qty_released or 0),
            qty_remaining=max(0.0, remaining),
            status=r.status,
            created_at=r.created_at,
            released_at=r.released_at,
        ))
    return SOReservationSummary(
        reservations=out, total_reserved=total_reserved, total_released=total_released,
    )


@router.post("/{so_id}/reservations/{reservation_id}/release", response_model=SOReservationSummary)
async def release_so_reservation(
    so_id: uuid.UUID,
    reservation_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    # allocate: whoever pins cartons in Allocate from stock can hand one back.
    current_user: User = Depends(require_any_permission("sales_order.edit", "sales_order.allocate")),
):
    """Hand a reservation back to the free pool without shipping it.

    The planner's escape hatch: an order put on hold, or stock the customer no
    longer wants held. Deliberately a status flip and not a delete — the row is
    the record of what the PR netted away, and deleting it would make the run's
    missing MO unexplainable after the fact.
    """
    r = (await db.execute(
        select(StockReservation).filter(
            StockReservation.id == reservation_id,
            StockReservation.sales_order_id == so_id,
        )
    )).scalars().first()
    if not r:
        raise HTTPException(status_code=404, detail="Reservation not found")
    if r.status != "ACTIVE":
        raise HTTPException(status_code=400, detail=f"Reservation already {r.status}")

    r.status = "RELEASED"
    r.released_at = datetime.utcnow()
    await db.commit()

    await audit_service.log_activity(
        db, user_id=current_user.id, action="RELEASE",
        entity_type="StockReservation", entity_id=str(reservation_id),
        details=f"Released {float(r.qty or 0) - float(r.qty_released or 0):g} reserved from SO {so_id}",
    )
    await manager.broadcast({"type": "SALES_ORDER_UPDATE", "id": str(so_id)})
    return await get_so_reservations(so_id, False, db, current_user)


async def _allocation_lines(db: AsyncSession, so: SalesOrder) -> list[SOAllocationLine]:
    """Per line: what's still owed, the free on-hand qty, and the packed cartons
    that could cover it.

    `free` comes from the same Availability ledger Production Run netting uses,
    so what is allocated here is exactly what that netting no longer sees.
    Cartons offered are packed to stock (or for an order no longer open), GOOD,
    on hand, the line's item/variant/size, and claimed by nobody: not pinned by
    another allocation, not on any live pick list.
    """
    fulfilment = await so_fulfilment_service.fulfilment_map(db, [so.id])
    avail = await netting_service.Availability.create(db)
    pinned_all = await packing_service.pinned_carton_ids(db)
    exclude = await packing_service.allocated_unit_ids(db, so_id=so.id) | set(pinned_all)
    line_sizes = await packing_service.line_size_names(db, [l.id for l in so.lines])

    per_line: dict[str, list] = {}
    for line in so.lines:
        per_line[str(line.id)] = await packing_service.available_packed_units(
            db, line.item_id, attribute_value_ids=[str(v.id) for v in line.attribute_values],
            color_id=line.color_id, exclude_ids=exclude, limit=500,
            size_name=line_sizes.get(str(line.id)),
        )

    # This order's pinned cartons, still held — shown per line, releasable.
    pinned_rows = (await db.execute(
        select(StockReservation, Batch, StockBalance)
        .join(Batch, Batch.id == StockReservation.batch_id)
        .outerjoin(StockBalance, (StockBalance.batch_key == cast(Batch.id, String)) & (StockBalance.qty > 0))
        .filter(StockReservation.sales_order_id == so.id, StockReservation.status == "ACTIVE")
        .order_by(Batch.created_at)
    )).all()

    batches = [b for units in per_line.values() for b, _ in units] + [b for _, b, _ in pinned_rows]
    bals = [bal for units in per_line.values() for _, bal in units] + [bal for _, _, bal in pinned_rows if bal]
    po_rows = {
        po_id: (po_so_status, uom2, factor, factor_uom)
        for po_id, po_so_status, uom2, factor, factor_uom in (await db.execute(
            select(PackingOrder.id, SalesOrder.status, PackingOrder.uom2,
                   PackingOrder.uom2_factor, PackingOrder.uom2_length_uom)
            .outerjoin(SalesOrder, SalesOrder.id == PackingOrder.sales_order_id)
            .filter(PackingOrder.id.in_({b.packing_order_id for b in batches}))
        )).all()
    } if batches else {}
    loc_codes = dict((await db.execute(
        select(Location.id, Location.code).filter(Location.id.in_({b.location_id for b in bals}))
    )).all()) if bals else {}
    size_names = await packing_service.batch_size_names(db, [b.id for b in batches])

    def carton(b: Batch, bal, qty=None, reservation_id=None) -> SOAllocCarton:
        _, _u, factor, factor_uom = po_rows.get(b.packing_order_id, (None, None, None, None))
        return SOAllocCarton(
            batch_id=b.id, batch_number=b.batch_number, package_no=b.package_no,
            location=loc_codes.get(bal.location_id) if bal else None,
            qty=float(qty if qty is not None else (bal.qty if bal else 0)),
            alt_qty=float(b.alt_qty) if b.alt_qty is not None else None,
            alt_uom=(_u or b.alt_uom),
            alt_factor=float(factor) if factor else None,
            alt_factor_uom=factor_uom if factor else None,
            # Display only — the carton's stamped size with its target and range.
            size=stock_service._bom_size_label(b.bom_size_snapshot) or size_names.get(str(b.id), (None, None))[1],
            packed_at=b.created_at, reservation_id=reservation_id,
        )

    await _populate_variant_attrs(db, [so])
    out = []
    for line in so.lines:
        _populate_line(line)
        f = fulfilment.get(str(line.id)) or {}
        ordered = f.get("ordered_base")
        dispatched = float(f.get("dispatched") or 0)
        allocated = float(f.get("allocated") or 0)
        _on_hand, free = await avail.free_on_hand(
            line.item_id, [str(v.id) for v in line.attribute_values], line.color_id,
            size_token=_line_size_token(avail.sizes, line),
        )
        offered = [
            carton(b, bal) for b, bal in per_line[str(line.id)]
            # Packed for an order that is still open = that order's box.
            if po_rows.get(b.packing_order_id, (None,))[0] not in netting_service.OPEN_SO_STATUSES
        ]
        mine = [
            carton(b, bal, qty=float(r.qty or 0) - float(r.qty_released or 0), reservation_id=r.id)
            for r, b, bal in pinned_rows if r.sales_order_line_id == line.id
        ]
        out.append(SOAllocationLine(
            sales_order_line_id=line.id,
            item_id=line.item_id,
            item_code=getattr(line, "item_code", "") or "",
            item_name=getattr(line, "item_name", "") or "",
            uom=f.get("base_uom", "") or "",
            # Display only ("L-72 (70-74)") — nothing compares on this field.
            size=stock_service.join_size(line.size_display, line.size_measurement),
            variant_attributes=getattr(line, "variant_attributes", None),
            color_code=getattr(line, "color_code", None) or getattr(line, "color_name", None),
            color_hex=getattr(line, "color_hex", None),
            ordered=ordered,
            dispatched=dispatched,
            allocated=allocated,
            needed=max(0.0, ordered - dispatched - allocated) if ordered is not None else 0.0,
            free=free,
            cartons=offered,
            allocated_cartons=mine,
        ))
    return out


def _line_size_token(sizes, line: SalesOrderLine) -> str:
    # Same precedence `_load_reservations` reads a reservation's size with
    # (BOMSize first, then the line's own), or the row would land in another bucket.
    return (sizes.token_for_bom_size(line.bom_size)
            or sizes.token_for_size_id(line.size_id, line.size_label))


async def _load_so_with_lines(db: AsyncSession, so_id) -> SalesOrder:
    so = (await db.execute(
        select(SalesOrder).options(*_line_opts()).filter(SalesOrder.id == so_id)
    )).scalars().first()
    if not so:
        raise HTTPException(status_code=404, detail="SO not found")
    return so


@router.get("/{so_id}/allocation", response_model=list[SOAllocationLine])
async def get_so_allocation(
    so_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("sales_order.view")),
):
    """Per line: what is still needed and the packed cartons that could cover it."""
    return await _allocation_lines(db, await _load_so_with_lines(db, so_id))


@router.post("/{so_id}/allocate", response_model=list[SOAllocationLine])
async def allocate_so_from_stock(
    so_id: uuid.UUID,
    payload: SOAllocateRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("sales_order.allocate")),
):
    """Pin named packed cartons straight to SO lines — no Production Run.

    The industry-standard path for an order the shelf can already fill: the
    planner picks the boxes, they are promised here, the order ships them through
    Pick List/Shipment (its pick list suggests them first; nobody else's can take
    them), and a Production Run created later plans only the remainder. Each
    carton is one StockReservation row (production_run_id NULL, batch_id set), so
    netting, the SO page and goods-issue release treat it like any reservation.
    """
    # ponytail: one global lock serialises allocations against each other (two
    # planners can't both take the last pile); PR netting doesn't take it. The
    # unique index on an ACTIVE batch_id is the hard guard for the carton itself.
    await db.execute(text("SELECT pg_advisory_xact_lock(hashtext('so_stock_allocation'))"))
    so = await _load_so_with_lines(db, so_id)
    if so.status not in netting_service.OPEN_SO_STATUSES:
        raise HTTPException(status_code=400, detail=f"Cannot allocate stock to a {so.status} order")

    lines_by_id = {str(l.id): l for l in so.lines}
    state = {str(a.sales_order_line_id): a for a in await _allocation_lines(db, so)}
    sizes = await netting_service.SizeResolver.create(db)
    # `free` is per line; two lines of one order can draw on the same pile, so
    # what earlier lines of this request took is deducted as we go.
    taken: dict[tuple, float] = {}
    seen: set = set()
    created = []
    for req in payload.lines:
        key = str(req.sales_order_line_id)
        line, a = lines_by_id.get(key), state.get(key)
        if line is None:
            raise HTTPException(status_code=404, detail=f"Line {key} is not on this order")
        label = f"{a.item_code or a.item_name}{f' {a.size}' if a.size else ''}"
        if a.ordered is None:
            raise HTTPException(status_code=400, detail=f"{label}: no weight per unit on the item, so the ordered qty can't be stated in {a.uom or 'its stock unit'}")
        offered = {c.batch_id: c for c in a.cartons}
        picked = []
        for bid in req.batch_ids:
            if bid in seen or bid not in offered:
                raise HTTPException(status_code=409, detail=f"{label}: a chosen carton is no longer available for this line — reload and pick again")
            seen.add(bid)
            picked.append(offered[bid])
        total = sum(c.qty for c in picked)
        # Cartons are whole boxes: the last may overshoot, one more may not.
        if total - min(c.qty for c in picked) >= a.needed - 1e-6:
            raise HTTPException(status_code=400, detail=f"{label}: {total:g} {a.uom} is more cartons than the {a.needed:g} still needed")
        bucket = (str(line.item_id), stock_service._generate_variant_key(
            [str(v.id) for v in line.attribute_values], line.color_id), _line_size_token(sizes, line))
        if total > a.free - taken.get(bucket, 0.0) + 1e-6:
            raise HTTPException(status_code=400, detail=f"{label}: only {max(a.free - taken.get(bucket, 0.0), 0):g} {a.uom} is free — the rest of this stock is already promised to open MOs or other orders")
        taken[bucket] = taken.get(bucket, 0.0) + total
        for c in picked:
            created.append(StockReservation(
                sales_order_id=so.id,
                sales_order_line_id=line.id,
                batch_id=c.batch_id,
                item_id=line.item_id,
                variant_key=bucket[1],
                attribute_value_ids=[str(v.id) for v in line.attribute_values],
                color_id=line.color_id,
                bom_size_id=line.bom_size_id,
                qty=c.qty,
                created_by_id=current_user.id,
            ))
    db.add_all(created)
    try:
        await db.flush()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="A chosen carton was just allocated elsewhere — reload and pick again")
    await so_fulfilment_service.recompute_so_status(db, so.id)
    await db.commit()

    numbers = [c.batch_number for a in state.values() for c in a.cartons if c.batch_id in seen]
    await audit_service.log_activity(
        db, user_id=current_user.id, action="ALLOCATE",
        entity_type="SalesOrder", entity_id=str(so.id),
        details=f"Allocated {len(created)} carton(s) from stock to SO {so.po_number}: {', '.join(numbers)}",
        changes={"cartons": [{"sales_order_line_id": str(r.sales_order_line_id), "batch_id": str(r.batch_id), "qty": r.qty} for r in created]},
    )
    await manager.broadcast({"type": "SALES_ORDER_UPDATE", "id": str(so.id)})
    return await _allocation_lines(db, await _load_so_with_lines(db, so_id))


@router.get("/{so_id}/pr-coverage", response_model=SOPRCoverageResponse)
async def get_so_pr_coverage(
    so_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("sales_order.view", "sales_order.create_pr", "production_run.view", "production_run.create")),
):
    """What this SO already has a Production Run for — the duplicate-PR guard.

    The SO list page's "Create Production Run" button needs to know which sizes and
    which (bom, attrs, color, labdip) entries are already covered. It used to derive
    that client-side from the *windowed* `/production-runs?limit=50` feed, which meant
    an SO whose PR had aged out of the newest 50 read as "not covered" and let the
    user create a second PR for work already planned. Two scoped queries here are
    both correct and far cheaper than shipping every PR's nested MO tree to the
    browser just to answer one click.
    """
    pr_ids = [
        r[0] for r in (
            await db.execute(select(ProductionRun.id).filter(ProductionRun.sales_order_id == so_id))
        ).all()
    ]
    if not pr_ids:
        return SOPRCoverageResponse(covered_size_ids=[], covered_size_tokens=[], covered_entries=[])

    # Sized coverage comes from the root MOs actually created (a PR entry can be
    # partially materialised), matching the client logic this replaces.
    size_rows = (
        await db.execute(
            select(ManufacturingOrder.bom_size_id, Size.name, BOMSize.label)
            .join(BOMSize, BOMSize.id == ManufacturingOrder.bom_size_id)
            .outerjoin(Size, Size.id == BOMSize.size_id)
            .filter(
                ManufacturingOrder.production_run_id.in_(pr_ids),
                ManufacturingOrder.bom_size_id.is_not(None),
            )
            .distinct()
        )
    ).all()
    size_ids = [str(r[0]) for r in size_rows]
    # An SO line no longer carries a BOMSize id, so the caller compares folded
    # size names. Same coverage, stated in the identity both sides can see.
    size_tokens = sorted({
        tok for tok in (
            netting_service.normalize_size_token(name or label)
            for _, name, label in size_rows
        ) if tok
    })

    entries = [
        SOPRCoverageEntry(
            bom_id=bom_id,
            attribute_value_ids=[str(v) for v in (attr_ids or [])],
            color_id=color_id,
            labdip_variant_code=labdip,
        )
        for bom_id, attr_ids, color_id, labdip in (
            await db.execute(
                select(
                    PRBomEntry.bom_id,
                    PRBomEntry.attribute_value_ids,
                    PRBomEntry.color_id,
                    PRBomEntry.labdip_variant_code,
                ).filter(PRBomEntry.pr_id.in_(pr_ids))
            )
        ).all()
    ]

    return SOPRCoverageResponse(
        covered_size_ids=size_ids, covered_size_tokens=size_tokens, covered_entries=entries
    )


@router.get("/{so_id}", response_model=SalesOrderResponse)
async def get_sales_order(
    so_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    # The pick list editor builds its Cartons to Pick rows from this order's
    # lines, so a picker without sales_order.view still needs to read it (no prices on it).
    current_user: User = Depends(require_any_permission(
        "sales_order.view", "sales_order.create_pr", "production_run.view", "production_run.create",
        "pick_list.view", "pick_list.scan", "shipment.view", "packing_order.create", "packing_order.edit",
    )),
):
    result = await db.execute(
        select(SalesOrder).options(*_line_opts()).filter(SalesOrder.id == so_id)
    )
    so = result.scalars().first()
    if not so:
        raise HTTPException(status_code=404, detail="Sales order not found")
    for line in so.lines:
        _populate_line(line)
    await _populate_fulfilment(db, [so])
    await _populate_variant_attrs(db, [so])
    return so

@router.put("/{so_id}", response_model=SalesOrderResponse)
async def update_sales_order(so_id: uuid.UUID, payload: SalesOrderUpdate, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_permission('sales_order.edit'))):
    result = await db.execute(select(SalesOrder).filter(SalesOrder.id == so_id))
    so = result.scalars().first()
    if not so:
        raise HTTPException(status_code=404, detail="SO not found")

    if so.status not in ["PENDING", "READY"]:
        raise HTTPException(status_code=400, detail=f"Cannot edit SO with status '{so.status}'")

    if payload.po_number != so.po_number:
        dup = await db.execute(select(SalesOrder).filter(SalesOrder.po_number == payload.po_number))
        if dup.scalars().first():
            raise HTTPException(status_code=400, detail=f"PO Number '{payload.po_number}' already exists")

    so.po_number = payload.po_number
    so.customer_po_ref = payload.customer_po_ref
    so.customer_name = payload.customer_name
    so.order_date = payload.order_date or so.order_date
    so.notes = payload.notes

    line_ids_result = await db.execute(
        select(SalesOrderLine.id).where(SalesOrderLine.sales_order_id == so_id)
    )
    line_ids = line_ids_result.scalars().all()

    # Once production is behind a line its qty is fixed, but its shade can still
    # change until dyeing begins (greige is undyed). A changed shade is carried onto
    # the line's root MOs below — the colour is part of how an MO pegs to its line.
    shade_moves = await _check_line_edits(db, so_id, payload.lines)

    # An edit rebuilds every line from scratch, and `packing_orders.sales_order_line_id`
    # is ON DELETE SET NULL — so a plain edit would quietly orphan the packing links
    # that decide whether this order is READY. Snapshot the links plus each old line's
    # variant identity here, then re-point them onto the equivalent new line below.
    old_identity = {}
    pack_refs = []
    alloc_refs = []
    if line_ids:
        old_identity = {
            str(r[0]): (r[1], r[2], r[3], r[4], r[5], r[6])
            for r in (
                await db.execute(
                    select(
                        SalesOrderLine.id, SalesOrderLine.item_id, SalesOrderLine.bom_id,
                        SalesOrderLine.bom_size_id, SalesOrderLine.size_id,
                        SalesOrderLine.size_label, SalesOrderLine.color_id,
                    ).where(SalesOrderLine.sales_order_id == so_id)
                )
            ).all()
        }
        pack_refs = (
            await db.execute(
                select(PackingOrder.id, PackingOrder.sales_order_line_id)
                .where(PackingOrder.sales_order_line_id.in_(line_ids))
            )
        ).all()
        # Allocations from stock hang off the line the same way.
        alloc_refs = (
            await db.execute(
                select(StockReservation.id, StockReservation.sales_order_line_id)
                .where(StockReservation.sales_order_line_id.in_(line_ids))
            )
        ).all()

        await db.execute(sa_delete(sales_order_line_values).where(
            sales_order_line_values.c.sales_order_line_id.in_(line_ids)
        ))
    await db.execute(sa_delete(SalesOrderLine).where(SalesOrderLine.sales_order_id == so_id))
    await db.flush()

    new_lines = []
    new_by_old_id = {}
    for line in payload.lines:
        db_line = SalesOrderLine(
            sales_order_id=so.id,
            item_id=line.item_id,
            qty=line.qty,
            due_date=line.due_date,
            internal_confirmation_date=line.internal_confirmation_date,
            ket_stock=line.ket_stock,
            qty_kg=line.qty_kg,
            qty2=line.qty2,
            uom2=line.uom2,
            uom2_factor=line.uom2_factor,
            bom_id=line.bom_id,
            bom_size_id=line.bom_size_id,
            size_id=line.size_id,
            size_label=line.size_label,
            color_id=line.color_id,
            labdip_variant_code=line.labdip_variant_code,
            labdip_item_id=line.labdip_item_id,
            no_color_swatch=line.no_color_swatch,
        )
        if line.attribute_value_ids:
            attr_result = await db.execute(select(AttributeValue).filter(AttributeValue.id.in_(line.attribute_value_ids)))
            db_line.attribute_values = attr_result.scalars().all()
        db.add(db_line)
        new_lines.append(db_line)
        if line.id:
            new_by_old_id[str(line.id)] = db_line

    if pack_refs or alloc_refs:
        await db.flush()  # ids are assigned on INSERT, not on construction
        new_by_identity = {}
        for l in new_lines:
            new_by_identity.setdefault(
                (l.item_id, l.bom_id, l.bom_size_id, l.size_id, l.size_label, l.color_id), l.id
            )
        def _successor(old_line_id):
            kept = new_by_old_id.get(str(old_line_id))
            return kept.id if kept is not None else new_by_identity.get(old_identity.get(str(old_line_id)))

        for po_id, old_line_id in pack_refs:
            new_id = _successor(old_line_id)
            if new_id:
                await db.execute(
                    sa_update(PackingOrder)
                    .where(PackingOrder.id == po_id)
                    .values(sales_order_line_id=new_id)
                )
        for r_id, old_line_id in alloc_refs:
            new_id = _successor(old_line_id)
            if new_id:
                await db.execute(
                    sa_update(StockReservation)
                    .where(StockReservation.id == r_id)
                    .values(sales_order_line_id=new_id)
                )

    for mo_ids, line, dropped, added in shade_moves:
        await _move_shade(db, mo_ids, line.color_id, line.labdip_variant_code, dropped, added)

    await db.commit()

    # Line qtys may have moved past (or back under) what is packed.
    if await so_fulfilment_service.recompute_so_status(db, so_id):
        await db.commit()

    final_result = await db.execute(
        select(SalesOrder)
        .options(*_line_opts())
        .filter(SalesOrder.id == so.id)
    )
    so_refreshed = final_result.scalars().first()

    for line in so_refreshed.lines:
        _populate_line(line)
    await _populate_fulfilment(db, [so_refreshed])
    await _populate_variant_attrs(db, [so_refreshed])

    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="UPDATE",
        entity_type="SalesOrder",
        entity_id=str(so.id),
        details=f"Updated SO {so_refreshed.po_number}"
    )

    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return so_refreshed

async def _check_line_edits(db: AsyncSession, so_id, lines: list) -> list:
    """Refuse a qty change on a line with production behind it, and a shade change
    once its dyeing has begun. -> [(root MO ids, payload line)] whose shade moves."""
    if not any(l.id for l in lines):
        return []
    old = {
        str(r[0]): r
        for r in (
            await db.execute(
                select(SalesOrderLine.id, SalesOrderLine.qty, SalesOrderLine.color_id,
                       SalesOrderLine.labdip_variant_code)
                .where(SalesOrderLine.sales_order_id == so_id)
            )
        ).all()
    }
    attrs: dict = {}
    for lid, vid in (await db.execute(
        select(sales_order_line_values.c.sales_order_line_id, sales_order_line_values.c.attribute_value_id)
        .where(sales_order_line_values.c.sales_order_line_id.in_([r[0] for r in old.values()]))
    )).all():
        attrs.setdefault(str(lid), set()).add(vid)
    progress = await so_fulfilment_service.mo_progress_map(db, [so_id])
    moves = []
    for n, line in enumerate(lines, start=1):
        prev, prog = old.get(str(line.id)), progress.get(str(line.id))
        if prev is None or prog is None:
            continue
        if prog["started"] and abs(float(line.qty or 0) - float(prev[1] or 0)) > 1e-6:
            raise HTTPException(status_code=400, detail=f"Line {n}: production has started, so its quantity can't change")
        old_attrs, new_attrs = attrs.get(str(line.id), set()), set(line.attribute_value_ids or [])
        if (line.color_id, line.labdip_variant_code or None, new_attrs) == (prev[2], prev[3] or None, old_attrs):
            continue
        swapped = old_attrs ^ new_attrs
        if swapped and (await db.execute(
            select(AttributeValue.id).join(Attribute, Attribute.id == AttributeValue.attribute_id)
            .filter(AttributeValue.id.in_(swapped), Attribute.system_role == "combo").limit(1)
        )).scalars().first():
            raise HTTPException(status_code=400, detail=f"Line {n}: production is planned, so its combo can't change")
        if prog["color_locked"]:
            raise HTTPException(status_code=400, detail=f"Line {n}: dyeing has started, so its colour can't change")
        held = (await db.execute(
            select(StockReservation.id).filter(
                StockReservation.sales_order_line_id == prev[0], StockReservation.status == "ACTIVE",
            ).limit(1)
        )).scalars().first()
        if held:
            raise HTTPException(status_code=400, detail=f"Line {n}: stock is allocated in the old colour; release it before changing the colour")
        roots = [uuid.UUID(m["mo_id"]) for m in prog["mos"]]
        bases = await dyed_bases(db, f"Line {n}", roots, prev[2], prev[3])
        moves.append((roots + bases, line, old_attrs - new_attrs, new_attrs - old_attrs))
    return moves


async def dyed_bases(db: AsyncSession, label: str, root_ids: list, color_id, labdip_code) -> list:
    """The component MOs made in these orders' colour (the base dyed for a printed article,
    see mrp_service.inherited_shade). Refuses once one is being dyed, or when another
    order needs it in the old colour."""
    bases = (await db.execute(
        select(ManufacturingOrder.id, ManufacturingOrder.code).distinct()
        .join(MODependency, MODependency.required_mo_id == ManufacturingOrder.id)
        .where(
            MODependency.dependent_mo_id.in_(root_ids),
            or_(ManufacturingOrder.color_id.isnot(None), ManufacturingOrder.labdip_variant_code.isnot(None)),
            ManufacturingOrder.color_id.is_not_distinct_from(color_id),
            ManufacturingOrder.labdip_variant_code.is_not_distinct_from(labdip_code or None),
        )
    )).all()
    if not bases:
        return []
    ids = [b.id for b in bases]
    begun = (await db.execute(
        select(WorkOrder.id).join(WorkCenter, WorkCenter.id == WorkOrder.work_center_id).where(
            WorkOrder.manufacturing_order_id.in_(ids), WorkOrder.status.notin_(("PENDING", "CANCELLED")),
            WorkCenter.center_type.in_(so_fulfilment_service.DYE_CENTER_TYPES),
        ).limit(1)
    )).first() or (await db.execute(
        select(MOCompletion.id).where(MOCompletion.mo_id.in_(ids), MOCompletion.rejected.is_(False)).limit(1)
    )).first()
    if begun:
        raise HTTPException(status_code=400, detail=f"{label}: dyeing has started on {bases[0].code}, so its colour can't change")
    shared = (await db.execute(
        select(MODependency.dependent_mo_id).where(
            MODependency.required_mo_id.in_(ids), MODependency.dependent_mo_id.notin_(root_ids)).limit(1)
    )).first()
    if shared:
        raise HTTPException(status_code=400, detail=f"{label}: {bases[0].code} is dyed for another order line too, so its colour can't change")
    return ids


async def _move_shade(db: AsyncSession, mo_ids: list, color_id, labdip_code, dropped: set, added: set) -> None:
    """Re-shade a line's root MOs (colour code + Colors attribute), the PR entries they
    were made from, and re-pick the planned recipe on their not-yet-started dyeing WOs.
    `mo_ids` also holds the dyed bases of a printed line; greige and beams are undyed."""
    from app.api.work_orders import _match_recipe_by_color
    recipe = await _match_recipe_by_color(db, color_id)
    added_vals = (await db.execute(select(AttributeValue).filter(AttributeValue.id.in_(added)))).scalars().all() if added else []
    mos = (await db.execute(
        select(ManufacturingOrder).options(selectinload(ManufacturingOrder.attribute_values))
        .filter(ManufacturingOrder.id.in_(mo_ids))
    )).unique().scalars().all()
    for mo in mos:
        if mo.production_run_id and not mo.is_shared_component:
            entries = (await db.execute(select(PRBomEntry).where(
                PRBomEntry.pr_id == mo.production_run_id,
                PRBomEntry.bom_id == mo.bom_id,
                PRBomEntry.color_id.is_not_distinct_from(mo.color_id),
                PRBomEntry.labdip_variant_code.is_not_distinct_from(mo.labdip_variant_code),
            ))).scalars().all()
            for e in entries:
                e.color_id, e.labdip_variant_code = color_id, labdip_code
                kept_ids = [a for a in (e.attribute_value_ids or []) if uuid.UUID(a) not in dropped]
                e.attribute_value_ids = kept_ids + [str(a) for a in added if str(a) not in kept_ids]
        mo.color_id = color_id
        mo.labdip_variant_code = labdip_code
        mo.attribute_values = [v for v in mo.attribute_values if v.id not in dropped] + [
            v for v in added_vals if v not in mo.attribute_values
        ]
    dye_wcs = select(WorkCenter.id).where(WorkCenter.center_type.in_(so_fulfilment_service.DYE_CENTER_TYPES))
    await db.execute(
        sa_update(WorkOrder)
        .where(WorkOrder.manufacturing_order_id.in_(mo_ids), WorkOrder.status == "PENDING",
               WorkOrder.work_center_id.in_(dye_wcs))
        .values(planned_recipe_id=recipe.id if recipe else None)
    )


async def _close_reservations(db: AsyncSession, so_id, new_status: str) -> int:
    """Mark this SO's ACTIVE stock reservations RELEASED/CANCELLED. Returns the count."""
    rows = (await db.execute(
        select(StockReservation).filter(
            StockReservation.sales_order_id == so_id,
            StockReservation.status == "ACTIVE",
        )
    )).scalars().all()
    now = datetime.utcnow()
    for r in rows:
        r.status = new_status
        r.released_at = now
    return len(rows)


@router.put("/{so_id}/status", response_model=SalesOrderResponse)
async def update_sales_order_status(so_id: uuid.UUID, status: str, reason: str | None = None, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_permission('sales_order.edit'))):
    result = await db.execute(
        select(SalesOrder)
        .options(*_line_opts())
        .filter(SalesOrder.id == so_id)
    )
    so = result.scalars().first()
    if not so:
        raise HTTPException(status_code=404, detail="SO not found")

    prev_status = so.status
    valid_statuses = ["PENDING", "READY", "PARTIAL", "SENT", "DELIVERED", "CANCELLED"]
    if status not in valid_statuses:
        raise HTTPException(status_code=400, detail="Invalid status")

    # Closing a delivered or cancelled order, and undoing that, are the same authority.
    if ({"DELIVERED", "CANCELLED"} & {status, prev_status}) and status != prev_status \
            and not user_has_permission(current_user, 'sales_order.close'):
        raise HTTPException(status_code=403, detail="Missing permission: sales_order.close")

    # Closing is "the customer has it all" (SENT), or a deliberate short-close of
    # a partly shipped order — which has to say why. Anything earlier would
    # close an order nobody shipped.
    reason = (reason or "").strip()
    # A customer cancel can come after the PR and MOs exist; those are left as
    # they are (cancel them, or finish them to stock), so the order says why.
    if status == "CANCELLED" and prev_status != "CANCELLED" and not reason:
        raise HTTPException(status_code=400, detail="A reason is required to cancel an order")
    if status == "DELIVERED" and prev_status != "DELIVERED":
        if prev_status == "PARTIAL" and not reason:
            raise HTTPException(status_code=400, detail="A reason is required to close a partially shipped order")
        if prev_status not in ("SENT", "PARTIAL"):
            raise HTTPException(status_code=400, detail=f"Cannot close a {prev_status} order — only SENT or PARTIAL orders can be closed")

    released_pls: list[str] = []
    if status in ("DELIVERED", "CANCELLED") and status != prev_status:
        # Picking moves no stock — a pick list is only a claim on its cartons — so
        # one left open on a closed order hides them from every other order forever.
        # Cancel the ones still on the floor; one already loaded on a shipment is
        # the loading deck's call, so refuse rather than pull it off a printed note.
        open_pls = (await db.execute(
            select(PickList).options(selectinload(PickList.shipment)).filter(
                PickList.sales_order_id == so.id,
                PickList.status.notin_(("DISPATCHED", "CANCELLED")),
            )
        )).scalars().all()
        on_ship = [pl for pl in open_pls if pl.shipment_id]
        if on_ship:
            pl = on_ship[0]
            raise HTTPException(
                status_code=400,
                detail=f"Pick list {pl.code} is loaded on shipment {pl.shipment.code if pl.shipment else ''} — dispatch it or unload it there first",
            )
        for pl in open_pls:
            pl.status = "CANCELLED"
            released_pls.append(pl.code)

    if status in ("DELIVERED", "CANCELLED"):
        # The two states a person decides; everything else is derived.
        so.status = status
        if status == "DELIVERED":
            so.delivered_at = datetime.utcnow()
    else:
        # PENDING/READY/PARTIAL/SENT come from packed + dispatched cartons
        # (so_fulfilment_service.derive_status). Writing one by hand let "Mark as
        # Sent" skip the shipment's goods issue, so stock never left. Asking for
        # any of them re-derives instead — which is also how a closed order reopens.
        so.status = "PENDING"
        await so_fulfilment_service.recompute_so_status(db, so.id)
        status = so.status

    # An order that has left the open set no longer holds on-hand FG. Netting
    # already filters reservations by open SO status, so this is bookkeeping, not
    # correctness — it stops rows sitting ACTIVE forever and keeps the SO's own
    # reservation panel honest. CANCELLED is a cancel, the rest are a release.
    if status not in netting_service.OPEN_SO_STATUSES:
        await _close_reservations(
            db, so.id,
            "CANCELLED" if status == "CANCELLED" else "RELEASED",
        )

    await db.commit()

    for line in so.lines:
        _populate_line(line)
    await _populate_fulfilment(db, [so])
    await _populate_variant_attrs(db, [so])

    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="STATUS_CHANGE",
        entity_type="SalesOrder",
        entity_id=str(so.id),
        details=f"Status: {prev_status} -> {status}" + (f" (reason: {reason})" if reason else "")
                + (f"; cancelled pick list(s) {', '.join(released_pls)}" if released_pls else ""),
        changes=audit_service.diff({"status": prev_status}, {"status": status}),
    )

    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return so

@router.delete("/{so_id}")
async def delete_sales_order(so_id: uuid.UUID, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_permission('sales_order.delete'))):
    result = await db.execute(select(SalesOrder).filter(SalesOrder.id == so_id))
    so = result.scalars().first()
    if not so:
        raise HTTPException(status_code=404, detail="SO not found")

    mo_count = (await db.execute(
        select(func.count()).select_from(ManufacturingOrder).filter(ManufacturingOrder.sales_order_id == so_id)
    )).scalar()
    if mo_count:
        raise HTTPException(status_code=400, detail=f"Cannot delete SO: {mo_count} manufacturing order(s) still reference it")

    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="DELETE",
        entity_type="SalesOrder",
        entity_id=str(so.id),
        details=f"Deleted SO {so.po_number}",
        commit=False,
    )
    await db.delete(so)
    await db.commit()

    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return {"status": "success"}


@router.get("/{so_id}/lineage")
async def get_sales_order_lineage(
    so_id: uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("sales_order.view", "sales_order.create_pr", "production_run.view", "production_run.create")),
):
    """Full production lineage for a Sales Order: SO → Production Runs → MOs → WOs → beams.

    Shows everything produced for this SO so users can see how every MO, WO and beam
    ties back to the order that started it. Shared component MOs (consolidated greige/base)
    are nested under the root MO that depends on them, with the dependency qty."""
    so_result = await db.execute(select(SalesOrder).filter(SalesOrder.id == so_id))
    so = so_result.scalars().first()
    if not so:
        raise HTTPException(status_code=404, detail="SO not found")

    pr_result = await db.execute(
        select(ProductionRun)
        .filter(ProductionRun.sales_order_id == so_id)
        .order_by(ProductionRun.created_at)
    )
    prs = pr_result.scalars().all()
    pr_ids = [pr.id for pr in prs]

    # Load every MO under those PRs with the data needed to build the tree
    mos_by_pr: dict = {}
    all_mos: list = []
    if pr_ids:
        mos_result = await db.execute(
            select(ManufacturingOrder)
            .options(
                selectinload(ManufacturingOrder.item),
                selectinload(ManufacturingOrder.work_orders).joinedload(WorkOrder.work_center),
                selectinload(ManufacturingOrder.required_dependencies),
                # For variant_labels: which colour/combo/size each MO is making.
                selectinload(ManufacturingOrder.attribute_values).joinedload(AttributeValue.attribute),
            )
            .filter(ManufacturingOrder.production_run_id.in_(pr_ids))
        )
        for mo in mos_result.scalars().unique().all():
            mos_by_pr.setdefault(mo.production_run_id, []).append(mo)
            all_mos.append(mo)

    # Beams produced by any WO under this SO: source_wo_id → beam Batch
    all_wo_ids = [wo.id for mo in all_mos for wo in mo.work_orders]
    beams_by_wo: dict = {}
    if all_wo_ids:
        batch_rows = await db.execute(
            select(Batch).options(joinedload(Batch.item)).filter(Batch.source_wo_id.in_(all_wo_ids))
        )
        batches = batch_rows.scalars().all()
        keys = [str(b.id) for b in batches]
        remaining_map: dict = {}
        if keys:
            bal = await db.execute(
                select(StockBalance.batch_key, func.sum(StockBalance.qty))
                .filter(StockBalance.batch_key.in_(keys))
                .group_by(StockBalance.batch_key)
            )
            remaining_map = {k: float(v or 0) for k, v in bal.all()}
        for b in batches:
            beams_by_wo.setdefault(b.source_wo_id, []).append({
                "id": str(b.id),
                "batch_number": b.batch_number,
                "item_code": b.item.code if b.item else None,
                "ends": b.ends,
                "remaining": remaining_map.get(str(b.id), 0.0),
            })

    def wo_node(wo) -> dict:
        return {
            "id": str(wo.id),
            "code": wo.code,
            "name": wo.name,
            "sequence": wo.sequence,
            "work_center_name": wo.work_center.name if wo.work_center else None,
            "status": wo.status,
            "qty": float(wo.qty) if wo.qty is not None else None,
            "beams": beams_by_wo.get(wo.id, []),
        }

    def mo_node(mo, dep_qty=None) -> dict:
        return {
            "id": str(mo.id),
            "code": mo.code,
            "item_code": mo.item.code if mo.item else None,
            "item_name": mo.item.name if mo.item else None,
            "qty": float(mo.qty),
            "status": mo.status,
            "is_shared_component": mo.is_shared_component,
            "dep_qty": dep_qty,
            # Sibling MOs of one PR differ only by variant — name it, as the loom card does.
            **mo_variant_service.variant_labels(mo),
            "work_orders": [wo_node(w) for w in sorted(mo.work_orders, key=lambda x: x.sequence)],
            "component_mos": [],
        }

    production_runs = []
    for pr in prs:
        pr_mos = mos_by_pr.get(pr.id, [])
        comp_map = {mo.id: mo for mo in pr_mos if mo.is_shared_component}
        roots = [mo for mo in pr_mos if not mo.is_shared_component]
        root_nodes = []
        pegged: set = set()
        for r in roots:
            rn = mo_node(r)
            for dep in r.required_dependencies:
                comp = comp_map.get(dep.required_mo_id)
                if comp:
                    pegged.add(dep.required_mo_id)
                    rn["component_mos"].append(mo_node(comp, dep_qty=float(dep.qty)))
            root_nodes.append(rn)
        # Components not pegged to any root (defensive — should be rare)
        unpegged = [mo_node(c) for cid, c in comp_map.items() if cid not in pegged]
        production_runs.append({
            "id": str(pr.id),
            "code": pr.code,
            "status": pr.status,
            "manufacturing_orders": root_nodes,
            "unpegged_components": unpegged,
        })

    return {
        "sales_order": {
            "id": str(so.id),
            "po_number": so.po_number,
            "customer_name": so.customer_name,
            "status": so.status,
        },
        "production_runs": production_runs,
    }
