from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import ORJSONResponse
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session
from sqlalchemy import select, func
from app.db.session import get_async_db, get_db
from app.services import stock_service, audit_service, kpi_service, packing_service
from app.services.xlsx_service import xlsx_response, zone_or_400, local_cell
from app.core.ws_manager import manager
from app.core.pagination import PageParams, PageWindow
from app.schemas import StockBalanceResponse, PaginatedStockBalanceResponse, PaginatedStockLedgerResponse, StockEntryCreate, StockTransferCreate, StockBulkTransferCreate, BookingStockRow, BookingDemandMO, BookingSupplyMO, BookingSupplyPO, BookingReservedSO, PaginatedBookingStockResponse
from app.models.auth import User
from app.api.auth import require_permission, require_any_permission, get_current_admin
from app.api.batches import _require_lot_scope
from app.models.item import Item
from app.services.item_service import category_scope_ids, category_scope_clause, require_category_scope
from app.models.location import Location
from app.models.stock_balance import StockBalance, stock_balance_values
from app.models.audit import AuditLog
from app.models.work_order import WorkOrder
from app.models.routing import WorkCenter
from app.models.goods_receipt import GoodsReceipt
from app.models.purchase import PurchaseOrder
from datetime import datetime
from typing import Optional
import asyncio as _asyncio
import time
import uuid as _uuid

# reference_types whose reference_id is a raw entity UUID (str(entity.id)) rather
# than a human-readable code — these need a resolved label for display.
_WO_REF_TYPES = {"Staging", "Staging On Line", "Beam Merge", "Work Order"}
# Beam movements are pegged to the loom (beam_service stamps the work center id).
_WC_REF_TYPES = {"Beam Mount", "Beam Dismount", "Beam Leftover", "Beam Leftover Variance"}


def _ref_uuids(rows, types) -> list:
    out = []
    for rid in {r.reference_id for r in rows if r.reference_type in types and r.reference_id}:
        try:
            out.append(_uuid.UUID(rid))
        except (ValueError, TypeError):
            pass
    return out

router = APIRouter()

# reference_type vocabulary is a handful of fixed strings stamped by services when
# they write ledger rows — it changes essentially never. Without caching, the ledger
# page ran an unconditional (unfiltered by date/location/etc) DISTINCT scan over the
# WHOLE stock_ledger table on every single load just to fill a filter dropdown; on a
# prod DB with real history that's a full-table scan for a value that hasn't changed
# since last request.
_ref_types_cache: dict = {"value": None, "at": 0.0}
_REF_TYPES_TTL_SECONDS = 300


async def _get_reference_types(db: AsyncSession) -> list[str]:
    now = time.monotonic()
    if _ref_types_cache["value"] is not None and now - _ref_types_cache["at"] < _REF_TYPES_TTL_SECONDS:
        return _ref_types_cache["value"]
    from app.models.stock_ledger import StockLedger
    result = sorted([
        rt for rt in (await db.execute(select(StockLedger.reference_type).distinct())).scalars().all() if rt
    ])
    _ref_types_cache["value"] = result
    _ref_types_cache["at"] = now
    return result

@router.get("/stock", response_model=PaginatedStockLedgerResponse)
async def get_stock_ledger(
    start_date: Optional[datetime] = Query(None),
    end_date: Optional[datetime] = Query(None),
    search: Optional[str] = Query(None, description="Match item name/code or reference id"),
    location_id: Optional[str] = Query(None, description="Location id, or comma-separated ids (e.g. a warehouse plus its descendants)"),
    category_id: Optional[str] = Query(None, description="Item category id, or comma-separated ids (a category plus its descendants)"),
    reference_type: Optional[str] = Query(None),
    direction: Optional[str] = Query(None, description="'in' (qty >= 0) or 'out' (qty < 0)"),
    sort_by: Optional[str] = Query(None, description="date | item | category | location | qty"),
    sort_dir: Optional[str] = Query(None, description="asc | desc"),
    # Ledger print takes 1000; never the whole append-only table in one response.
    window: PageWindow = Depends(PageParams(default_size=100, max_size=1000, allow_uncapped=False)),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("stock_ledger.view", "stock_on_hand.view"))
):
    from app.models.stock_ledger import StockLedger
    from sqlalchemy import or_, case
    from sqlalchemy.orm import selectinload, joinedload

    # Build the shared filter set once so the page query, count, and aggregates
    # all describe the exact same slice of the ledger.
    conditions = []
    if start_date:
        conditions.append(StockLedger.created_at >= start_date)
    if end_date:
        conditions.append(StockLedger.created_at <= end_date)
    if location_id:
        loc_ids = [x for x in location_id.split(",") if x]
        conditions.append(StockLedger.location_id.in_(loc_ids) if len(loc_ids) > 1 else StockLedger.location_id == loc_ids[0])
    if category_id:
        cat_ids = [x for x in category_id.split(",") if x]
        if cat_ids:
            conditions.append(StockLedger.item_id.in_(
                select(Item.id).where(Item.category_id.in_(cat_ids))
            ))
    scope = category_scope_clause(Item.category_id, await category_scope_ids(db, current_user))
    if scope is not None:
        conditions.append(StockLedger.item_id.in_(select(Item.id).where(scope)))
    if reference_type:
        conditions.append(StockLedger.reference_type == reference_type)
    if direction == "in":
        conditions.append(StockLedger.qty_change >= 0)
    elif direction == "out":
        conditions.append(StockLedger.qty_change < 0)
    if search and search.strip():
        # Tokenised: every whitespace-separated token must match somewhere
        # (item name/code or reference). Typing "BEAM 1" has to find
        # "BEAM  150 - 90" even when the stored name carries a double space or a
        # non-breaking space — those render identically in HTML, so a literal
        # substring match silently returns nothing.
        from app.models.batch import Batch
        from app.models.color import Color
        from app.models.manufacturing import ManufacturingOrder
        for tok in search.split():
            term = f"%{tok}%"
            item_sub = select(Item.id).where(or_(Item.name.ilike(term), Item.code.ilike(term)))
            # The row's lot (its number, supplier lot, or the pending lab-dip code of
            # the MO that produced it) and its shade — every code the row displays.
            lot_sub = (
                select(Batch.id)
                .outerjoin(WorkOrder, WorkOrder.id == Batch.source_wo_id)
                .outerjoin(ManufacturingOrder, ManufacturingOrder.id == WorkOrder.manufacturing_order_id)
                .where(or_(Batch.batch_number.ilike(term), Batch.vendor_lot.ilike(term),
                           ManufacturingOrder.labdip_variant_code.ilike(term)))
            )
            color_sub = select(Color.id).where(or_(Color.code.ilike(term), Color.customer_color_code.ilike(term)))
            conditions.append(or_(
                StockLedger.reference_id.ilike(term), StockLedger.notes.ilike(term), StockLedger.item_id.in_(item_sub),
                StockLedger.batch_id.in_(lot_sub), StockLedger.color_id.in_(color_sub),
            ))

    total = (await db.execute(
        select(func.count(StockLedger.id)).where(*conditions)
    )).scalar() or 0

    # In / out totals over the WHOLE filtered set (the page-level sum would lie).
    agg = (await db.execute(
        select(
            func.coalesce(func.sum(case((StockLedger.qty_change > 0, StockLedger.qty_change), else_=0)), 0),
            func.coalesce(func.sum(case((StockLedger.qty_change < 0, StockLedger.qty_change), else_=0)), 0),
        ).where(*conditions)
    )).first()
    total_in = float(agg[0] or 0)
    total_out = float(agg[1] or 0)

    # Sort in SQL, not on the loaded page — a page-local sort shows the wrong rows.
    # id is the tiebreak so OFFSET never repeats or skips a row between pages.
    from app.models.category import Category
    from sqlalchemy import nullslast
    page_q = select(StockLedger).where(*conditions)
    sort_col = {
        "date": StockLedger.created_at,
        "qty": StockLedger.qty_change,
        "item": Item.name,
        "category": Category.name,
        "location": Location.name,
    }.get(sort_by or "")
    if sort_by in ("item", "category"):
        page_q = page_q.join(Item, Item.id == StockLedger.item_id)
    if sort_by == "category":
        page_q = page_q.outerjoin(Category, Category.id == Item.category_id)
    if sort_by == "location":
        page_q = page_q.join(Location, Location.id == StockLedger.location_id)
    if sort_col is None:
        order = [StockLedger.created_at.desc()]
    else:
        order = [nullslast(sort_col.asc() if (sort_dir or "").lower().startswith("a") else sort_col.desc())]
    rows = (await db.execute(
        window.apply(
            page_q
            .options(selectinload(StockLedger.attribute_values), joinedload(StockLedger.batch))
            .order_by(*order, StockLedger.id.desc())
        )
    )).scalars().all()

    # Resolve item + location display fields for just this page (small IN queries),
    # so the client renders straight from the response instead of cross-referencing
    # whatever happens to be loaded in its caches.
    item_ids = {r.item_id for r in rows}
    loc_ids = {r.location_id for r in rows}
    item_map = {}
    if item_ids:
        for iid, nm, cd, uom, cat_id, cat_name in (await db.execute(
            select(Item.id, Item.name, Item.code, Item.uom, Item.category_id, Category.name)
            .outerjoin(Category, Category.id == Item.category_id)
            .where(Item.id.in_(item_ids))
        )).all():
            item_map[iid] = (nm, cd, uom, cat_id, cat_name)
    loc_map = {}
    if loc_ids:
        for lid, nm in (await db.execute(
            select(Location.id, Location.name).where(Location.id.in_(loc_ids))
        )).all():
            loc_map[lid] = nm

    # Some reference_types store the raw entity UUID (str(entity.id)) instead of a
    # human-readable code — resolve those to a friendly label so the ledger never
    # surfaces a bare UUID to the user.
    ref_label_map: dict[str, str] = {}
    wo_uuids = _ref_uuids(rows, _WO_REF_TYPES)
    if wo_uuids:
        for wid, code, name in (await db.execute(
            select(WorkOrder.id, WorkOrder.code, WorkOrder.name).where(WorkOrder.id.in_(wo_uuids))
        )).all():
            ref_label_map[str(wid)] = code or name

    wc_uuids = _ref_uuids(rows, _WC_REF_TYPES)
    if wc_uuids:
        for wid, code, name in (await db.execute(
            select(WorkCenter.id, WorkCenter.code, WorkCenter.name).where(WorkCenter.id.in_(wc_uuids))
        )).all():
            ref_label_map[str(wid)] = name or code

    gr_uuids = _ref_uuids(rows, {"Goods Receipt"})
    if gr_uuids:
        for gid, po_number in (await db.execute(
            select(GoodsReceipt.id, PurchaseOrder.po_number)
            .join(PurchaseOrder, PurchaseOrder.id == GoodsReceipt.po_id)
            .where(GoodsReceipt.id.in_(gr_uuids))
        )).all():
            ref_label_map[str(gid)] = po_number

    # Variant identity, in the shape LotChips reads (variant_attributes + Color
    # Library fields): the row's own attribute values and colour, resolved through
    # the same key folding the balance table uses. Size is not a variant attribute —
    # a lot's only size identity is its BOM-size snapshot, so unlotted rows have none.
    row_keys = {r.id: stock_service._generate_variant_key([v.id for v in (r.attribute_values or [])], r.color_id) for r in rows}
    variant_info = await stock_service.describe_variant_keys(db, row_keys.values())
    # A lot ordered against an unapproved lab dip has no shade yet — only its MO's
    # pending code, which LotChips shows as a pending chip.
    lot_ids = {r.batch_id for r in rows if r.batch_id}
    labdip_map: dict = {}
    if lot_ids:
        from app.models.batch import Batch
        from app.models.manufacturing import ManufacturingOrder
        for bid, code in (await db.execute(
            select(Batch.id, ManufacturingOrder.labdip_variant_code)
            .join(WorkOrder, WorkOrder.id == Batch.source_wo_id)
            .join(ManufacturingOrder, ManufacturingOrder.id == WorkOrder.manufacturing_order_id)
            .where(Batch.id.in_(lot_ids), ManufacturingOrder.labdip_variant_code.isnot(None))
        )).all():
            labdip_map[bid] = code

    # Transfers already undone (their group id is a reversal's reference_id), and
    # reversal rows labelled with the route of the transfer they undid.
    group_ids = {str(r.transfer_group_id) for r in rows if r.transfer_group_id}
    rev_ref_ids = {r.reference_id for r in rows if r.reference_type == "Transfer Reversal"}
    reversed_groups: set[str] = set()
    if group_ids:
        reversed_groups = set((await db.execute(
            select(StockLedger.reference_id).where(
                StockLedger.reference_type == "Transfer Reversal", StockLedger.reference_id.in_(group_ids),
            )
        )).scalars().all())
    if rev_ref_ids:
        valid = []
        for x in rev_ref_ids:
            try:
                valid.append(_uuid.UUID(x))
            except ValueError:
                pass
        for gid, route in (await db.execute(
            select(StockLedger.transfer_group_id, StockLedger.reference_id)
            .where(StockLedger.transfer_group_id.in_(valid)).distinct()
        )).all() if valid else []:
            ref_label_map[str(gid)] = route

    # A carton's alt unit is its packing order's; a hand-made lot names its own.
    from app.models.packing import PackingOrder
    po_ids = {r.batch.packing_order_id for r in rows
              if r.batch and r.batch.alt_qty is not None and not r.batch.alt_uom and r.batch.packing_order_id}
    po_uom = dict((await db.execute(
        select(PackingOrder.id, PackingOrder.uom2).where(PackingOrder.id.in_(po_ids))
    )).all()) if po_ids else {}

    def _alt_change(r):
        """The move restated as the lot's counted alt figure — never derived from
        kilos by a factor, since a carton's printed count is what was packed. A
        part-move takes its share of the lot's net weight."""
        b = r.batch
        unit = b and b.alt_qty is not None and (b.alt_uom or po_uom.get(b.packing_order_id))
        if not unit:
            return None, None
        q, w = float(r.qty_change), float(b.weight_kg or 0)
        n = float(b.alt_qty) * (min(abs(q) / w, 1.0) if w > 0 else 1.0)
        return round(n if q >= 0 else -n, 2), unit

    items = []
    for r in rows:
        nm, cd, uom, cat_id, cat_name = item_map.get(r.item_id, ("", "", "", None, None))
        alt_change, alt_uom = _alt_change(r)
        vinfo = variant_info.get(row_keys[r.id], {})
        items.append({
            "id": r.id,
            "item_id": r.item_id,
            "item_name": nm or "",
            "item_code": cd or "",
            "item_uom": uom or "",
            "item_category_id": cat_id,
            "item_category_name": cat_name,
            "attribute_value_ids": [v.id for v in (r.attribute_values or [])],
            "location_id": r.location_id,
            "location_name": loc_map.get(r.location_id, "") or "",
            "qty_change": float(r.qty_change),
            "alt_qty_change": alt_change,
            "alt_uom": alt_uom,
            "qty_cones_change": r.qty_cones_change,
            "qty_boxes_change": r.qty_boxes_change,
            "qty_drums_change": r.qty_drums_change,
            "reference_type": r.reference_type,
            "reference_id": r.reference_id,
            "reference_label": ref_label_map.get(r.reference_id),
            "notes": r.notes,
            "transfer_group_id": r.transfer_group_id,
            "reversed": r.transfer_group_id is not None and str(r.transfer_group_id) in reversed_groups,
            "batch_id": r.batch_id,
            "batch_number": r.batch.batch_number if r.batch else None,
            "vendor_lot": r.batch.vendor_lot if r.batch else None,
            "size_label": stock_service._bom_size_label(r.batch.bom_size_snapshot) if r.batch else None,
            "variant_attributes": vinfo.get("variant_attributes", []),
            "color_code": vinfo.get("color_code"),
            "color_name": vinfo.get("color_name"),
            "color_hex": vinfo.get("color_hex"),
            "labdip_variant_code": labdip_map.get(r.batch_id) if not vinfo.get("color_code") else None,
            "created_at": r.created_at,
        })

    reference_types = await _get_reference_types(db)

    return window.envelope(
        items,
        total,
        total_in=total_in,
        total_out=total_out,
        reference_types=reference_types,
    )


@router.get("/stock/ledger/export")
async def export_stock_ledger(
    start_date: Optional[datetime] = Query(None),
    end_date: Optional[datetime] = Query(None),
    search: Optional[str] = Query(None),
    location_id: Optional[str] = Query(None),
    category_id: Optional[str] = Query(None),
    reference_type: Optional[str] = Query(None),
    direction: Optional[str] = Query(None),
    sort_by: Optional[str] = Query(None),
    sort_dir: Optional[str] = Query(None),
    tz: str = Query("Asia/Jakarta", description="Viewer's display timezone for the Date column"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("stock_ledger.export")),
):
    """The Stock Ledger grid as an .xlsx — the whole filtered set, not the page.

    Reuses the list endpoint uncapped so the file can never disagree with the grid.
    """
    zone = zone_or_400(tz)
    data = await get_stock_ledger(
        start_date=start_date, end_date=end_date, search=search, location_id=location_id,
        category_id=category_id, reference_type=reference_type, direction=direction,
        sort_by=sort_by, sort_dir=sort_dir,
        window=PageWindow(page=1, size=0, offset=0, limit=None),
        db=db, current_user=current_user,
    )

    def _row(r: dict) -> list:
        color = " ".join(x for x in (r["color_code"], r["color_name"]) if x) or r["labdip_variant_code"]
        attrs = ", ".join(f"{a['name']}: {a['value']}" for a in r["variant_attributes"])
        return [
            local_cell(r["created_at"], zone), r["item_code"], r["item_name"], r["item_category_name"], r["location_name"],
            r["batch_number"], r["vendor_lot"], color or None, attrs or None, r["size_label"],
            r["reference_type"], r["reference_label"] or r["reference_id"],
            r["qty_change"], r["item_uom"], r["alt_qty_change"], r["alt_uom"],
            r["qty_cones_change"] or None, r["qty_boxes_change"] or None, r["qty_drums_change"] or None,
            r["notes"],
        ]

    return xlsx_response(
        "Stock Ledger",
        [
            "Date", "Item Code", "Item Name", "Category", "Location", "Lot", "Supplier Lot",
            "Color", "Attributes", "Size", "Reference Type", "Reference", "Qty", "UOM", "Alt Qty", "Alt UOM",
            "Cones", "Boxes", "Drums", "Notes",
        ],
        (_row(r) for r in data["items"]),
        "stock-ledger",
        footer=["Total In", data["total_in"], "Total Out", data["total_out"]],
    )


@router.post("/stock", status_code=201)
async def create_stock_entry(
    payload: StockEntryCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('stock_on_hand.adjust'))
):
    item_result = await db.execute(select(Item).filter(Item.code == payload.item_code))
    item = item_result.scalars().first()
    if not item:
        raise HTTPException(status_code=404, detail=f"Item '{payload.item_code}' not found")

    await require_category_scope(db, current_user, item.category_id)

    loc_result = await db.execute(select(Location).filter(Location.code == payload.location_code))
    location = loc_result.scalars().first()
    if not location:
        raise HTTPException(status_code=404, detail=f"Location '{payload.location_code}' not found")

    if payload.batch_id:
        from app.models.batch import Batch
        lot_item = (await db.execute(select(Batch.item_id).filter(Batch.id == payload.batch_id))).scalar()
        if lot_item is None:
            raise HTTPException(status_code=404, detail="Lot not found")
        if lot_item != item.id:
            raise HTTPException(status_code=400, detail="Lot belongs to a different item")

    attribute_value_ids = [str(uid) for uid in payload.attribute_value_ids]
    await stock_service.add_stock_entry(
        db=db,
        item_id=item.id,
        location_id=location.id,
        color_id=payload.color_id,
        qty_change=payload.qty,
        reference_type=payload.reference_type,
        reference_id=payload.reference_id,
        attribute_value_ids=attribute_value_ids,
        batch_id=payload.batch_id,
        cones_change=payload.qty_cones or 0,
        boxes_change=payload.qty_boxes or 0,
        drums_change=payload.qty_drums or 0,
        notes=(payload.notes or "").strip() or None,
    )
    await db.commit()

    await audit_service.log_activity(
        db=db,
        user_id=current_user.id,
        action="CREATE",
        entity_type="StockEntry",
        entity_id=str(item.id),
        changes=audit_service.added({
            "item": payload.item_code,
            "location": payload.location_code,
            "qty": payload.qty,
            "reason": payload.reference_id,
            "note": (payload.notes or "").strip() or None,
            "batch_id": str(payload.batch_id) if payload.batch_id else None,
        }),
    )

    await manager.broadcast({"type": "STOCK_UPDATE"})
    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return {"status": "success", "message": "Stock entry recorded"}


@router.post("/stock/transfer", status_code=201)
async def transfer_stock(
    payload: StockTransferCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('stock_on_hand.move')),
):
    if payload.qty <= 0:
        raise HTTPException(status_code=400, detail="qty must be positive")
    if payload.from_location_id == payload.to_location_id:
        raise HTTPException(status_code=400, detail="Source and destination locations must differ")

    item_result = await db.execute(select(Item).filter(Item.id == payload.item_id))
    item = item_result.scalars().first()
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")

    await require_category_scope(db, current_user, item.category_id)

    loc_result = await db.execute(
        select(Location).filter(Location.id.in_([payload.from_location_id, payload.to_location_id]))
    )
    locs = {loc.id: loc for loc in loc_result.scalars().all()}
    if len(locs) != 2:
        raise HTTPException(status_code=404, detail="Location not found")

    if item.lot_tracked and not payload.batch_id:
        raise HTTPException(status_code=400, detail=f"Item {item.code} is lot-tracked — select a lot/batch to transfer")
    if payload.batch_id:
        # Moving a lot is a lot action: both bins must sit inside the role's locations,
        # as on Lot Management (category is checked above).
        await _require_lot_scope(db, current_user, None, payload.from_location_id, payload.to_location_id)

    attrs = [str(u) for u in payload.attribute_value_ids]
    ref = f"{locs[payload.from_location_id].code} -> {locs[payload.to_location_id].code}"

    c = payload.qty_cones or 0
    b = payload.qty_boxes or 0
    d = payload.qty_drums or 0
    note = (payload.notes or "").strip() or None
    group = _uuid.uuid4()

    # OUT first — per-batch negative stock guard blocks over-transfer
    await stock_service.add_stock_entry(
        db, item_id=item.id, location_id=payload.from_location_id,
        qty_change=-payload.qty, reference_type="Transfer", reference_id=ref,
        attribute_value_ids=attrs, batch_id=payload.batch_id, color_id=payload.color_id,
        cones_change=-c, boxes_change=-b, drums_change=-d, notes=note, transfer_group_id=group,
    )
    await stock_service.add_stock_entry(
        db, item_id=item.id, location_id=payload.to_location_id,
        qty_change=payload.qty, reference_type="Transfer", reference_id=ref,
        attribute_value_ids=attrs, batch_id=payload.batch_id, color_id=payload.color_id,
        cones_change=c, boxes_change=b, drums_change=d, notes=note, transfer_group_id=group,
    )
    await db.commit()

    await audit_service.log_activity(
        db=db,
        user_id=current_user.id,
        action="TRANSFER",
        entity_type="StockEntry",
        entity_id=str(item.id),
        changes=audit_service.added({"item": item.code, "qty": payload.qty, "route": ref, "batch_id": str(payload.batch_id) if payload.batch_id else None}),
    )

    await manager.broadcast({"type": "STOCK_UPDATE"})
    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return {"status": "success", "message": "Transfer recorded"}


@router.post("/stock/transfer/{group_id}/reverse", status_code=201)
async def reverse_transfer(
    group_id: _uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('stock_on_hand.move')),
):
    """Undo a transfer entered by mistake: every leg is posted back in reverse
    (the goods leave the destination and return to the source), so the operator can
    then move it again correctly. Refused once the moved stock has been used."""
    from app.models.stock_ledger import StockLedger
    from sqlalchemy.orm import selectinload
    legs = (await db.execute(
        select(StockLedger).options(selectinload(StockLedger.attribute_values))
        .where(StockLedger.transfer_group_id == group_id)
        .with_for_update()  # serialises two reversals so the check below sees the first
    )).scalars().all()
    if not legs:
        raise HTTPException(status_code=404, detail="Transfer not found")
    already = (await db.execute(
        select(func.count()).select_from(StockLedger).where(
            StockLedger.reference_type == "Transfer Reversal", StockLedger.reference_id == str(group_id),
        )
    )).scalar()
    if already:
        raise HTTPException(status_code=400, detail="This transfer was already reversed")
    item = (await db.execute(select(Item).filter(Item.id == legs[0].item_id))).scalars().first()
    if item:
        await require_category_scope(db, current_user, item.category_id)

    # Take the goods out of the destination before putting them back at the source,
    # so the negative-stock guard sees the destination as it really stands.
    for leg in sorted(legs, key=lambda e: float(e.qty_change) < 0):
        await stock_service.add_stock_entry(
            db, item_id=leg.item_id, location_id=leg.location_id,
            qty_change=-float(leg.qty_change), reference_type="Transfer Reversal", reference_id=str(group_id),
            attribute_value_ids=[str(v.id) for v in leg.attribute_values], batch_id=leg.batch_id, color_id=leg.color_id,
            cones_change=-(leg.qty_cones_change or 0), boxes_change=-(leg.qty_boxes_change or 0),
            drums_change=-(leg.qty_drums_change or 0), notes=f"Reversal of {leg.reference_id}",
            no_spill=True,
        )
    await db.commit()

    await audit_service.log_activity(
        db=db,
        user_id=current_user.id,
        action="TRANSFER",
        entity_type="StockEntry",
        entity_id=str(legs[0].item_id),
        details=f"Reversed transfer {legs[0].reference_id}",
        changes={"transfer_group_id": str(group_id)},
    )
    await manager.broadcast({"type": "STOCK_UPDATE"})
    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})
    return {"status": "success", "message": "Transfer reversed"}


@router.post("/stock/transfer/bulk", status_code=201)
async def transfer_stock_bulk(
    payload: StockBulkTransferCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('stock_on_hand.move')),
):
    """Move several on-hand rows to ONE destination in a single transaction.

    All-or-nothing: every line is validated up front and all ledger writes share
    one commit, so a negative-stock guard tripping on line 7 rolls back lines 1-6
    rather than leaving a half-done move on the floor.
    """
    if not payload.lines:
        raise HTTPException(status_code=400, detail="No lines to transfer")

    item_ids = {ln.item_id for ln in payload.lines}
    loc_ids = {ln.from_location_id for ln in payload.lines} | {payload.to_location_id}

    items_result = await db.execute(select(Item).filter(Item.id.in_(item_ids)))
    items = {it.id: it for it in items_result.scalars().all()}
    locs_result = await db.execute(select(Location).filter(Location.id.in_(loc_ids)))
    locs = {loc.id: loc for loc in locs_result.scalars().all()}
    if payload.to_location_id not in locs:
        raise HTTPException(status_code=404, detail="Destination location not found")

    # Validate everything before writing anything.
    for idx, ln in enumerate(payload.lines, start=1):
        item = items.get(ln.item_id)
        if not item:
            raise HTTPException(status_code=404, detail=f"Line {idx}: item not found")
        if ln.qty <= 0:
            raise HTTPException(status_code=400, detail=f"Line {idx} ({item.code}): qty must be positive")
        if ln.from_location_id not in locs:
            raise HTTPException(status_code=404, detail=f"Line {idx} ({item.code}): source location not found")
        if ln.from_location_id == payload.to_location_id:
            raise HTTPException(status_code=400, detail=f"Line {idx} ({item.code}): already at the destination location")
        await require_category_scope(db, current_user, item.category_id, prefix=f"Line {idx} ({item.code}): ")
        if item.lot_tracked and not ln.batch_id:
            raise HTTPException(status_code=400, detail=f"Line {idx}: item {item.code} is lot-tracked — select a lot to transfer")
        if ln.batch_id:
            await _require_lot_scope(db, current_user, None, ln.from_location_id, payload.to_location_id)

    dest_code = locs[payload.to_location_id].code
    note = (payload.notes or "").strip() or None
    for ln in payload.lines:
        item = items[ln.item_id]
        attrs = [str(u) for u in ln.attribute_value_ids]
        ref = f"{locs[ln.from_location_id].code} -> {dest_code}"
        c = ln.qty_cones or 0
        b = ln.qty_boxes or 0
        d = ln.qty_drums or 0
        group = _uuid.uuid4()
        # OUT first — per-batch negative stock guard blocks over-transfer
        await stock_service.add_stock_entry(
            db, item_id=item.id, location_id=ln.from_location_id,
            qty_change=-ln.qty, reference_type="Transfer", reference_id=ref,
            attribute_value_ids=attrs, batch_id=ln.batch_id, color_id=ln.color_id,
            cones_change=-c, boxes_change=-b, drums_change=-d, notes=note, transfer_group_id=group,
        )
        await stock_service.add_stock_entry(
            db, item_id=item.id, location_id=payload.to_location_id,
            qty_change=ln.qty, reference_type="Transfer", reference_id=ref,
            attribute_value_ids=attrs, batch_id=ln.batch_id, color_id=ln.color_id,
            cones_change=c, boxes_change=b, drums_change=d, notes=note, transfer_group_id=group,
        )
    await db.commit()

    await audit_service.log_activity(
        db=db,
        user_id=current_user.id,
        action="TRANSFER",
        entity_type="StockEntry",
        entity_id=str(payload.to_location_id),
        details=f"Combined move of {len(payload.lines)} stock rows to {dest_code}",
        changes=audit_service.added({
            "destination": dest_code,
            "line_count": len(payload.lines),
            "lines": [
                {
                    "item": items[ln.item_id].code,
                    "from": locs[ln.from_location_id].code,
                    "qty": ln.qty,
                    "batch_id": str(ln.batch_id) if ln.batch_id else None,
                }
                for ln in payload.lines
            ],
        }),
    )

    await manager.broadcast({"type": "STOCK_UPDATE"})
    await kpi_service.invalidate_and_broadcast(db, {"type": "KPI_UPDATE"})

    return {"status": "success", "message": f"Moved {len(payload.lines)} rows to {dest_code}", "moved": len(payload.lines)}


# ── /stock/balance is the UNBOUNDED LOOKUP FEED — do NOT paginate it ──────────
# DataContext loads this whole list once and every consumer treats it as a *lookup
# table*, not a list: manufacturing material availability
# (frontend/app/components/manufacturing/useManufacturingHelpers.ts filters and
# iterates the full array), the desktop/mobile dashboards, the QR scanner view and
# the section home cards. Slicing it to a page would not truncate a list — it would
# silently return WRONG availability numbers for every item that fell off the page.
# Same reasoning as GET /partners/lookup, which exists for exactly this: the
# dropdowns and name resolution need every row, so the lookup feed stays whole
# while the list view pages against the windowed route.
#
# The Stock On-Hand *grid* uses GET /stock/balance/paginated below (mirroring the
# /items vs /items/lookup split). New list views go there; leave this one whole.
@router.get("/stock/balance", response_model=list[StockBalanceResponse])
async def get_stock_balance_api(
    item_ids: Optional[str] = None,
    lean: bool = Query(False, description="Only item/location/qty/lot/variant per row — the availability feed"),
    db: AsyncSession = Depends(get_async_db),
    # manufacturing_order / production_run view: an expanded MO reads its
    # components' In Stock from here.
    current_user: User = Depends(require_any_permission(
        "stock_on_hand.view", "lot.view", "work_order.view", "booking_stock.view", "quarantine.view",
        "manufacturing_order.view", "production_run.view")),
):
    # item_ids (comma-separated) scopes the plant-wide balance table to a handful
    # of items — pages that only need availability for a specific item set (e.g.
    # Packing) should pass this instead of pulling every balance row in the plant.
    ids = None
    if item_ids:
        import uuid as _uuid
        ids = []
        for raw in item_ids.split(","):
            raw = raw.strip()
            if not raw:
                continue
            try:
                ids.append(_uuid.UUID(raw))
            except ValueError:
                continue
    if lean:
        # Bypasses response_model on purpose: it would pad every row back out with
        # the 20 display fields this mode exists to leave off.
        return ORJSONResponse(await stock_service.get_stock_balances_lean(db, item_ids=ids))
    return await stock_service.get_all_stock_balances(db, user=current_user, item_ids=ids)


# Sort keys accepted by /stock/balance/paginated — they are the Stock On-Hand grid's
# sortable column keys, kept 1:1 with the header cells so the client can pass its own
# key straight through.
_SOH_SORT_KEYS = ("item", "itemCategory", "location", "warehouse", "batch", "mo", "wo", "qty", "packaging", "notes")


@router.get("/stock/balance/paginated", response_model=PaginatedStockBalanceResponse)
async def get_stock_balance_paginated(
    item_id: Optional[_uuid.UUID] = Query(None, description="One item only — the expanded row on Item Inventory"),
    search: Optional[str] = Query(None, description="Every word must match: item name/code, item category, location, warehouse, lot number, supplier lot, lot notes, MO/WO code, size, attribute value, colour"),
    location_id: Optional[str] = Query(None, description="Location id — matches that location plus any bin directly under it"),
    warehouse_id: Optional[str] = Query(None, description="Root-warehouse id above the row's location; '__uncat__' = stock on a top-level location itself"),
    category_id: Optional[str] = Query(None, description="Item category id, or comma-separated ids (a category plus its descendants)"),
    mo_code: Optional[str] = Query(None, description="Exact MO code — set by clicking a row's MO chip"),
    wo_code: Optional[str] = Query(None, description="Exact WO code — set by clicking a row's WO chip"),
    hide_rejected: bool = Query(False, description="Drop rows whose lot is QC-flagged (quality_status != GOOD)"),
    sort_by: Optional[str] = Query(None, description=" | ".join(_SOH_SORT_KEYS)),
    sort_dir: str = Query("asc", description="asc | desc"),
    window: PageWindow = Depends(PageParams(default_size=50)),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("stock_on_hand.view", "lot.view", "work_order.view", "booking_stock.view", "quarantine.view")),
):
    """Server-paginated stock-balance rows for the Stock On-Hand grid.

    Same row shape as /stock/balance (see StockBalanceResponse) but filtered,
    sorted and windowed in SQL instead of in the browser. The filters mirror the
    grid's controls exactly; the aggregates in the envelope are computed over the
    whole filtered set because the footer summary reads them.

    This is the LIST endpoint. /stock/balance stays the unbounded lookup feed —
    see the note above it.
    """
    from sqlalchemy import or_, and_, case, cast, String as SAString, nullslast
    from sqlalchemy.orm import aliased, selectinload
    from app.models.category import Category
    from app.models.batch import Batch
    from app.models.manufacturing import ManufacturingOrder, manufacturing_order_values
    from app.models.color import Color
    from app.models.attribute import Attribute, AttributeValue
    from app.models.packing import PackingOrder
    from app.services.stock_service import _bom_size_label

    # A shade's hex can live in the Color Library row (Color.hex) or, when that's
    # blank, the mirrored `Colors` variant attribute value the MO carries
    # (AttributeValue.hex) — same fallback chain resolveColorHex uses on the
    # frontend and _resolve_batch_variants resolves for /batches/paginated.
    # Scalar subquery (not a join) so a color pick doesn't multiply balance rows
    # the way joining the MO<->attribute-value M2M directly would.
    attr_color_hex = (
        select(AttributeValue.hex)
        .select_from(manufacturing_order_values)
        .join(AttributeValue, AttributeValue.id == manufacturing_order_values.c.attribute_value_id)
        .join(Attribute, Attribute.id == AttributeValue.attribute_id)
        .where(
            manufacturing_order_values.c.manufacturing_order_id == ManufacturingOrder.id,
            Attribute.system_role == "color",
        )
        .limit(1)
        .correlate(ManufacturingOrder)
        .scalar_subquery()
    )

    # Location + its parent + its grandparent: the hierarchy is warehouse > zone > bin,
    # so the root warehouse of a row is the grandparent for a bin and the parent for a
    # zone — exactly what the client's getWarehouseId/getWarehouseName walk up to.
    LocL = aliased(Location)
    LocP = aliased(Location)
    LocG = aliased(Location)
    # Root warehouse of the row — the location itself when it has no parent, so
    # stock booked straight onto a warehouse is still "in" that warehouse.
    wh_id_expr = func.coalesce(LocG.id, LocP.id, LocL.id)
    wh_name_expr = func.coalesce(LocG.name, LocP.name, LocL.name)

    # An all-zero balance row is not stock; get_all_stock_balances drops it in Python
    # and this must drop the same rows or the two endpoints disagree on `total`.
    nonzero = or_(
        StockBalance.qty != 0,
        func.coalesce(StockBalance.qty_cones, 0) != 0,
        func.coalesce(StockBalance.qty_boxes, 0) != 0,
        func.coalesce(StockBalance.qty_drums, 0) != 0,
    )
    # A lot is "rejected" only when it carries a non-GOOD QC flag; non-lotted rows and
    # unflagged lots are GOOD (matches the service's quality_status default).
    rejected_expr = and_(
        StockBalance.batch_key != "",
        Batch.quality_status.is_not(None),
        Batch.quality_status != "GOOD",
    )

    conditions = [nonzero]
    if item_id:
        conditions.append(StockBalance.item_id == item_id)
    if location_id:
        # The grid's location picker offers zones and bins; picking a zone also shows
        # the bins under it (client: location_id === filter || parent is the filter).
        conditions.append(or_(StockBalance.location_id == location_id, LocL.parent_id == location_id))
    if warehouse_id:
        if warehouse_id == "__uncat__":
            conditions.append(LocL.parent_id.is_(None))
        else:
            conditions.append(wh_id_expr == warehouse_id)
    if category_id:
        # Comma-separated descendant-inclusive id set, same contract as /stock — the
        # client already owns the category tree and expands the selection.
        cat_ids = [x for x in category_id.split(",") if x]
        if cat_ids:
            conditions.append(Item.category_id.in_(cat_ids))
    scope = category_scope_clause(Item.category_id, await category_scope_ids(db, current_user))
    if scope is not None:
        conditions.append(scope)
    if mo_code:
        conditions.append(ManufacturingOrder.code == mo_code)
    if wo_code:
        conditions.append(WorkOrder.code == wo_code)
    if hide_rejected:
        conditions.append(~rejected_expr)
    # Every word must match somewhere on the row; a size word filters on size alone
    # (stock_service.search_words), so "<item> L ORANGE" is that item, size L, Orange.
    KeyColor = aliased(Color)
    for tok, is_size in await stock_service.search_words(db, search):
        if is_size:
            conditions.append(stock_service.lot_size_clause(tok, True))
            continue
        term = f"%{tok}%"
        conditions.append(or_(
            stock_service.lot_size_clause(tok, False),
            # Variant attribute values on the balance (colour, combo, ...).
            select(stock_balance_values.c.balance_id)
            .join(AttributeValue, AttributeValue.id == stock_balance_values.c.attribute_value_id)
            .where(stock_balance_values.c.balance_id == StockBalance.id, AttributeValue.value.ilike(term))
            .exists(),
            Color.name.ilike(term),
            Item.name.ilike(term),
            Item.code.ilike(term),
            Category.name.ilike(term),
            LocL.name.ilike(term),
            wh_name_expr.ilike(term),
            Batch.batch_number.ilike(term),
            Batch.vendor_lot.ilike(term),
            Batch.notes.ilike(term),
            # The grid shows batch_number when it resolves and falls back to the raw
            # key otherwise, so the key is only searchable on that fallback — matching
            # it always would make bare uuids match on any hex letter/digit typed.
            and_(StockBalance.batch_key != "", Batch.batch_number.is_(None), StockBalance.batch_key.ilike(term)),
            ManufacturingOrder.code.ilike(term),
            WorkOrder.code.ilike(term),
            ManufacturingOrder.labdip_variant_code.ilike(term),
            # The shade chip: the producing MO's Color Library row, else the colour
            # folded into the balance key as a trailing `c:<uuid>` token. Shown as
            # customer_color_code or code (describe_variant_keys), so match both.
            Color.code.ilike(term),
            Color.customer_color_code.ilike(term),
            select(KeyColor.id).where(
                or_(KeyColor.code.ilike(term), KeyColor.customer_color_code.ilike(term), KeyColor.name.ilike(term)),
                StockBalance.variant_key.like(func.concat("%c:", cast(KeyColor.id, SAString))),
            ).exists(),
        ))

    def joined(stmt):
        """The one join graph shared by the page query, the count and the aggregates,
        so all three describe the exact same slice."""
        return (
            stmt.select_from(StockBalance)
            .join(Item, Item.id == StockBalance.item_id)
            .outerjoin(Category, Category.id == Item.category_id)
            .outerjoin(LocL, LocL.id == StockBalance.location_id)
            .outerjoin(LocP, LocP.id == LocL.parent_id)
            .outerjoin(LocG, LocG.id == LocP.parent_id)
            # batch_key is a plain string column, not a FK — cast the Batch PK to text
            # rather than the key to uuid, which would blow up on any non-uuid value.
            .outerjoin(Batch, cast(Batch.id, SAString) == StockBalance.batch_key)
            .outerjoin(WorkOrder, WorkOrder.id == Batch.source_wo_id)
            .outerjoin(ManufacturingOrder, ManufacturingOrder.id == WorkOrder.manufacturing_order_id)
            .outerjoin(Color, Color.id == ManufacturingOrder.color_id)
            .outerjoin(PackingOrder, PackingOrder.id == Batch.packing_order_id)
            .where(*conditions)
        )

    # Count + every footer aggregate in one pass over the filtered set. Computing these
    # from the page would report page-only numbers.
    agg = (await db.execute(joined(select(
        func.count(StockBalance.id),
        func.coalesce(func.sum(case((StockBalance.qty < 0, 1), else_=0)), 0),
        func.coalesce(func.sum(case((rejected_expr, 1), else_=0)), 0),
        func.coalesce(func.sum(case((rejected_expr, StockBalance.qty), else_=0)), 0),
        # Weight on screen: only kg-stocked items add up meaningfully (pcs/yard don't).
        func.coalesce(func.sum(case((func.lower(func.trim(Item.uom)) == "kg", StockBalance.qty), else_=0)), 0),
    )))).first()
    total = int(agg[0] or 0)
    negative_count = int(agg[1] or 0)
    rejected_count = int(agg[2] or 0)
    rejected_qty = float(agg[3] or 0)
    total_kg = float(agg[4] or 0)
    # "How much of this do I have?" — the filtered set summed per stock unit, plus
    # the cartons' alt-unit counts (Pcs, Yd), since a search can span several units.
    alt_uom_expr = func.coalesce(Batch.alt_uom, PackingOrder.uom2)
    qty_totals = [
        {"uom": u or "", "qty": float(q or 0), "alt": False}
        for u, q in (await db.execute(joined(select(Item.uom, func.sum(StockBalance.qty))).group_by(Item.uom).order_by(Item.uom))).all()
    ] + [
        {"uom": u, "qty": float(q or 0), "alt": True}
        for u, q in (await db.execute(
            joined(select(alt_uom_expr, func.sum(Batch.alt_qty)))
            .where(StockBalance.batch_key != "", Batch.alt_qty.is_not(None), alt_uom_expr.is_not(None))
            .group_by(alt_uom_expr).order_by(alt_uom_expr)
        )).all()
    ]

    # Unfiltered row count — the footer's "Total: N SKUs", which used to be the length
    # of the whole client-side array.
    total_rows = int((await db.execute(select(func.count(StockBalance.id)).where(nonzero))).scalar() or 0)

    # Lot label the grid sorts on: batch_number when resolvable, else the raw key,
    # NULL for non-lotted rows (which the client's sorter parks last either way).
    batch_label_expr = case(
        (StockBalance.batch_key != "", func.coalesce(Batch.batch_number, StockBalance.batch_key)),
        else_=None,
    )
    # Packaging sorts on the same total the grid shows: independent tallies, absolute.
    pkg_expr = (
        func.abs(func.coalesce(StockBalance.qty_cones, 0))
        + func.abs(func.coalesce(StockBalance.qty_boxes, 0))
        + func.abs(func.coalesce(StockBalance.qty_drums, 0))
    )
    sort_map = {
        "item": Item.name,
        "itemCategory": Category.name,
        "location": LocL.name,
        "warehouse": wh_name_expr,
        "batch": batch_label_expr,
        "mo": ManufacturingOrder.code,
        "wo": WorkOrder.code,
        "qty": StockBalance.qty,
        "packaging": pkg_expr,
        "notes": Batch.notes,
    }
    sort_col = sort_map.get(sort_by or "")
    descending = (sort_dir or "").lower().startswith("d")
    if sort_col is not None:
        order = [nullslast(sort_col.desc() if descending else sort_col.asc())]
    else:
        order = [Item.name.asc(), LocL.name.asc()]
    # Deterministic tiebreak: without it OFFSET/LIMIT can repeat or skip rows between
    # pages whenever the sort key ties.
    order.append(StockBalance.id.asc())

    rows = (await db.execute(
        window.apply(
            joined(select(
                StockBalance,
                Item.name, Item.code, Item.uom, Item.ends, Item.category_id, Category.name,
                Item.weight_per_unit, Item.weight_unit,
                LocL.name,
                Batch.batch_number, Batch.vendor_lot, Batch.quality_status, Batch.notes,
                Batch.bom_size_snapshot, Batch.ends,
                ManufacturingOrder.id, ManufacturingOrder.code, WorkOrder.code,
                ManufacturingOrder.labdip_variant_code, Color.code, Color.name,
                func.coalesce(Color.hex, attr_color_hex),
                Batch.alt_qty, func.coalesce(Batch.alt_uom, PackingOrder.uom2),
                PackingOrder.uom2_factor, PackingOrder.uom2_length_uom,
                PackingOrder.sample_weight_per_unit, PackingOrder.sample_weight_unit,
            ))
            .options(selectinload(StockBalance.attribute_values))
            .order_by(*order)
        )
    )).all()

    # The row's own key names its shade and attributes — the only source for a lot
    # with no MO (manual BAT, PU carton) or an unlotted coloured row. One query
    # per kind for the page (describe_variant_keys).
    by_key = await stock_service.describe_variant_keys(db, {r[0].variant_key for r in rows})

    # Low is a fact about the item, not the row: its stock in every location, whatever
    # the grid is filtered to.
    low = {
        item_id: {"on_hand": float(on_hand), "reorder_point": float(point)}
        for item_id, on_hand, point in (await db.execute(
            select(StockBalance.item_id, func.sum(StockBalance.qty), kpi_service.REORDER_POINT)
            .join(Item, Item.id == StockBalance.item_id)
            .where(StockBalance.item_id.in_({r[0].item_id for r in rows}))
            .group_by(StockBalance.item_id, Item.min_stock_level)
            .having(kpi_service.IS_LOW_STOCK)
        )).all()
    }

    items = []
    for (bal, i_name, i_code, i_uom, i_ends, i_cat_id, cat_name, i_wpu, i_wunit, loc_name,
         b_number, b_vendor_lot, b_quality, b_notes, b_snapshot, b_ends,
         mo_id, mo_code, wo_code,
         mo_labdip_code, color_code, color_name, color_hex,
         b_alt_qty, po_uom2, po_factor, po_length_uom, po_sample_wpu, po_sample_wunit) in rows:
        lotted = bool(bal.batch_key)
        notes = (b_notes or "").strip() if lotted else ""
        alt_uom = (po_uom2 or "").strip() if lotted and b_alt_qty is not None else ""
        key_info = by_key.get(bal.variant_key) or {}
        # Qty restated in yards. A carton counted in a length-based selling unit
        # (2 Pic @ 36 Yd) is its counted length; anything else goes through the
        # g/y — the packing order's sampled one if the carton has one, else the
        # item's. None when nothing bridges the UOM to a length.
        qty_yards = None
        if alt_uom and po_factor:
            qty_yards = packing_service.convert_length(float(b_alt_qty) * float(po_factor), po_length_uom, "yard")
        if qty_yards is None:
            wpu, wunit = (po_sample_wpu, po_sample_wunit) if (po_sample_wpu and po_sample_wunit) else (i_wpu, i_wunit)
            qty_yards = packing_service.to_yards(bal.qty, i_uom, wpu, wunit)
        # The producing MO's shade wins (same order as the lot pages); the key fills in.
        shade = (color_code, color_name, color_hex) if (lotted and color_code) else (
            key_info.get("color_code"), key_info.get("color_name"), key_info.get("color_hex"))
        items.append({
            "item_id": bal.item_id,
            "item_name": i_name or str(bal.item_id),
            "item_code": i_code or str(bal.item_id),
            "item_uom": i_uom or "",
            # A specific lot's ends overrides the item spec at beam birth (see
            # WorkOrder.ends) — same fallback chain as work_orders.py's beam WO helpers.
            "item_ends": b_ends if lotted and b_ends else i_ends,
            "item_category_id": i_cat_id,
            "item_category_name": cat_name,
            "location_id": bal.location_id,
            "location_name": loc_name or str(bal.location_id),
            "attribute_value_ids": [v.id for v in bal.attribute_values],
            "color_id": stock_service._parse_variant_key(bal.variant_key)[1],
            "qty": float(bal.qty),
            "qty_cones": int(bal.qty_cones or 0),
            "qty_boxes": int(bal.qty_boxes or 0),
            "qty_drums": int(bal.qty_drums or 0),
            "batch_key": bal.batch_key,
            "batch_number": b_number if lotted else None,
            "vendor_lot": (b_vendor_lot or None) if lotted else None,
            "size_label": _bom_size_label(b_snapshot) if lotted else None,
            "batch_notes": notes or None,
            "quality_status": b_quality if (lotted and b_quality and b_quality != "GOOD") else "GOOD",
            "mo_id": mo_id if lotted else None,
            "mo_code": mo_code if lotted else None,
            "wo_code": wo_code if lotted else None,
            # Shade identity of the MO that produced this lot (Color Library, via
            # source_wo -> MO.color_id) — same resolution /batches/paginated uses
            # (_resolve_batch_origins), so a lot's shade chip agrees everywhere.
            "color_code": shade[0],
            "color_name": shade[1],
            "color_hex": shade[2],
            "variant_attributes": key_info.get("variant_attributes") or [],
            "labdip_variant_code": mo_labdip_code if lotted else None,
            "alt_qty": float(b_alt_qty) if alt_uom else None,
            "alt_uom": alt_uom or None,
            # Length of ONE alt unit ("1 Pic = 36 yard") — per packing order, not per
            # item, so it rides the carton's own order. Null on hand-made lots.
            "alt_factor": float(po_factor) if alt_uom and po_factor else None,
            "alt_factor_uom": (po_length_uom or None) if alt_uom and po_factor else None,
            "qty_yards": round(qty_yards, 2) if qty_yards is not None else None,
            "low_stock": low.get(bal.item_id),
        })

    return window.envelope(
        items,
        total,
        negative_count=negative_count,
        rejected_count=rejected_count,
        rejected_qty=rejected_qty,
        total_kg=total_kg,
        total_rows=total_rows,
        qty_totals=qty_totals,
    )


@router.get("/stock/balance/export")
async def export_stock_balance(
    search: Optional[str] = Query(None),
    location_id: Optional[str] = Query(None),
    warehouse_id: Optional[str] = Query(None),
    category_id: Optional[str] = Query(None),
    mo_code: Optional[str] = Query(None),
    wo_code: Optional[str] = Query(None),
    hide_rejected: bool = Query(False),
    sort_by: Optional[str] = Query(None),
    sort_dir: str = Query("asc"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("stock_on_hand.export")),
):
    """The Stock On-Hand grid as an .xlsx — the whole filtered set, not the page.

    Reuses the paginated endpoint uncapped so the file can never disagree with
    what the grid shows for the same filters.
    """
    data = await get_stock_balance_paginated(
        item_id=None, search=search, location_id=location_id, warehouse_id=warehouse_id,
        category_id=category_id, mo_code=mo_code, wo_code=wo_code,
        hide_rejected=hide_rejected, sort_by=sort_by, sort_dir=sort_dir,
        window=PageWindow(page=1, size=0, offset=0, limit=None),
        db=db, current_user=current_user,
    )

    def _row(r: dict) -> list:
        color = " ".join(x for x in (r["color_code"], r["color_name"]) if x)
        attrs = ", ".join(f"{a['name']}: {a['value']}" for a in r["variant_attributes"])
        return [
            r["item_code"], r["item_name"], r["item_ends"], r["item_category_name"],
            r["location_name"], r["batch_number"], r["vendor_lot"], r["mo_code"], r["wo_code"],
            color or None, r["size_label"], attrs or None, r["qty"], r["item_uom"],
            r["qty_yards"], r["alt_qty"], r["alt_uom"],
            # Length of one alt unit, e.g. "36 Yard" for 1 Pic.
            f"{r['alt_factor']:g} {r['alt_factor_uom'] or ''}".strip() if r["alt_factor"] else None,
            r["qty_cones"] or None, r["qty_boxes"] or None, r["qty_drums"] or None,
            r["quality_status"], r["batch_notes"], "LOW" if r["low_stock"] else None,
        ]

    return xlsx_response(
        "Stock On Hand",
        [
            "Item Code", "Item Name", "Ends", "Category", "Location", "Lot", "Supplier Lot",
            "MO", "WO", "Color", "Size", "Attributes", "Qty", "UOM",
            "Yards", "Alt Qty", "Alt UOM", "Per Alt Unit", "Cones", "Boxes", "Drums",
            "QC Status", "Notes", "Low Stock",
        ],
        (_row(r) for r in data["items"]),
        "stock-on-hand",
        footer=["Total kg", None, None, None, None, None, None, None, None, None, None, None, data["total_kg"], "kg",
                round(sum(r["qty_yards"] or 0 for r in data["items"]), 2)],
        extra_sheets=[("Summary", ["Item Code", "Item Name", "Size", "Color", "Lots", "Qty", "UOM", "Yards"],
                       _summary_rows(data["items"]))],
    )


def _summary_rows(items: list[dict]) -> list[list]:
    """On-hand totalled per item + size + colour, across every location and lot —
    "how much JC 81-0627 size L Orange do we have" without a pivot table."""
    totals: dict[tuple, list] = {}
    for r in items:
        color = " ".join(x for x in (r["color_code"], r["color_name"]) if x) or None
        key = (r["item_code"], r["item_name"], r["size_label"], color, r["item_uom"])
        t = totals.setdefault(key, [0, 0.0, None])
        t[0] += 1
        t[1] += r["qty"] or 0
        if r["qty_yards"] is not None:
            t[2] = (t[2] or 0) + r["qty_yards"]
    return [
        [code, name, size, color, n, round(qty, 4), uom, round(yd, 2) if yd is not None else None]
        for (code, name, size, color, uom), (n, qty, yd) in sorted(
            totals.items(), key=lambda kv: tuple(x or "" for x in kv[0]))
    ]


# The netting pass below walks every ONGOING MO plant-wide and is independent of
# location_id/search/page/size (those only trim the already-computed row set) — so
# the expensive part is cached briefly and dropped whenever something that could
# change it broadcasts, instead of recomputed on every page load/refresh. Each
# process/worker holds its own cache and independently receives every broadcast
# (local or via Redis), so invalidation stays correct across multiple workers.
# Booking-stock netting is expensive (loads every open MO with 4 eager relations
# + a plant-wide on-hand aggregate). It changes on stock, MO, WO and PR mutations —
# all common in an active plant — so nulling the cache on every such event left it
# cold on nearly every page load. Instead we serve stale-while-revalidate: an
# invalidating event marks the rows stale but keeps serving them; the next request
# returns the stale rows immediately and kicks off a single background recompute so
# the following request is fresh. Booking stock is an advisory planning view, so a
# few-seconds-stale netting number between a mutation and the background refresh is
# an acceptable trade for never blocking a load on the full recompute.
_booking_cache: dict = {"rows": None, "at": 0.0, "stale": True, "refreshing": False}
_BOOKING_TTL_SECONDS = 60
_BOOKING_INVALIDATING_TYPES = {"STOCK_UPDATE", "MANUFACTURING_ORDER_UPDATE", "WORK_ORDER_UPDATE", "PRODUCTION_RUN_UPDATE"}

# Keep strong refs to in-flight background tasks so the event loop doesn't GC them
# mid-run (documented asyncio.create_task footgun).
_booking_bg_tasks: set = set()


def _invalidate_booking_cache(message: dict):
    if message.get("type") in _BOOKING_INVALIDATING_TYPES:
        _booking_cache["stale"] = True


manager.register_invalidation_hook(_invalidate_booking_cache)


async def booking_rows_cached() -> list:
    """Booking-stock rows, served from the same cache the /stock/availability
    endpoint uses (cold-compute, then stale-while-revalidate).

    Public so other views can net against plant-wide demand without duplicating
    _compute_booking_rows — the PR material panel does exactly that, and any second
    copy of this netting would drift from the Booking Stock page it must agree with.
    """
    now = time.monotonic()
    if _booking_cache["rows"] is None:
        return await _recompute_booking_cache()
    if _booking_cache["stale"] or now - _booking_cache["at"] >= _BOOKING_TTL_SECONDS:
        _spawn_booking_refresh()
    return _booking_cache["rows"]


async def _recompute_booking_cache() -> list:
    """Recompute booking rows on a fresh session and store them. Returns the rows."""
    from app.core.db_manager import db_manager
    async for session in db_manager.get_async_session():
        rows = await _compute_booking_rows(session)
        _booking_cache["rows"] = rows
        _booking_cache["at"] = time.monotonic()
        _booking_cache["stale"] = False
        return rows
    return []


async def _refresh_booking_cache_bg():
    """Background stale-while-revalidate refresh; at most one runs at a time."""
    if _booking_cache["refreshing"]:
        return
    _booking_cache["refreshing"] = True
    try:
        await _recompute_booking_cache()
    except Exception:
        # A failed background refresh must not crash anything — the stale rows keep
        # serving and the next invalidation/expiry will retry.
        pass
    finally:
        _booking_cache["refreshing"] = False


def _spawn_booking_refresh():
    task = _asyncio.create_task(_refresh_booking_cache_bg())
    _booking_bg_tasks.add(task)
    task.add_done_callback(_booking_bg_tasks.discard)


def warm_booking_cache() -> None:
    """Compute the first set of booking rows in the background at startup.

    Cold, the cache has no rows to serve stale, so `booking_rows_cached()` runs the
    whole plant-wide netting pass INLINE and the unlucky first caller waits it out —
    the first PR material panel expanded after a deploy, or the first /booking-stock
    load. Warming it costs the same one pass, just off the request path. Purely a
    head start: if it fails the cache stays cold and the next request behaves exactly
    as it does today."""
    _spawn_booking_refresh()


async def _compute_booking_rows(db: AsyncSession) -> list:
    """Booking-stock / material-availability netting.

    For every component demanded by an ONGOING manufacturing order (PENDING or
    IN_PROGRESS), nets physical on-hand against outstanding demand and against
    incoming scheduled receipts (the outstanding output of in-flight production
    MOs that produce the item, plus the unreceived qty of open purchase order
    lines — any PO not yet RECEIVED or CANCELLED):

        net_free = on_hand + incoming - required

    Committed-supply rule: a sales-order-linked root MO's outstanding output is
    promised to that order and is EXCLUDED from incoming — it never covers
    other demand. Shared-component/child MOs and uncommitted stock-build roots
    stay in supply.

    Demand is OUTSTANDING-based: a component is scaled by the MO's remaining
    output (MO.qty - completed), so already-produced quantity stops counting.

    Reserved: on-hand promised to an open sales order by `stock_reservations`
    (written when a PR's root FG netting covered part of an order from stock) is
    subtracted too, and seeds a row of its own even for an item no MO demands —
    otherwise this screen would call reserved FG free while PR netting refuses to
    plan against it, and the two would disagree about the same pile.

    Plant-level (location-agnostic) but SIZE-AWARE netting: rows are keyed by
    (item, variant, size token) and on-hand is summed across ALL stock locations.
    A size is a physical difference — 67 cm greige is not XL stock — and the MRP
    ledger buckets the same way, so a sized component shows one row per size here
    too. The generic "" bucket (unsized BOM, raw material, pre-feature lot) is
    shared: `netting_service.allocate_onhand` hands it to the sizes that need it
    rather than showing the same pile in full on every row.
    """
    from collections import defaultdict
    from uuid import UUID
    from sqlalchemy.orm import selectinload, joinedload
    from app.models.manufacturing import ManufacturingOrder
    from app.models.reservation import StockReservation
    from app.models.sales import SalesOrder
    from app.models.bom import BOMSize
    from app.services.netting_service import (
        _sales_order_linked_prs, _output_committed, OPEN_SO_STATUSES,
        SizeResolver, component_variants, allocate_onhand, onhand_size_rows, token_from_snapshot,
    )

    ONGOING = ("PENDING", "IN_PROGRESS", "DELIVERED")   # see netting_service.ONGOING
    mo_rows = (await db.execute(
        select(ManufacturingOrder)
        .where(ManufacturingOrder.status.in_(ONGOING))
        .options(
            selectinload(ManufacturingOrder.planned_components),
            selectinload(ManufacturingOrder.completions),
            selectinload(ManufacturingOrder.attribute_values),
            joinedload(ManufacturingOrder.bom),
        )
    )).unique().scalars().all()

    so_linked_prs = await _sales_order_linked_prs(db, mo_rows)

    # Size identity, resolved the same way the MRP ledger resolves it (one shared
    # helper on purpose — a private copy is exactly how these two surfaces drift).
    sizes = await SizeResolver.create(db)
    await sizes.load_items(db, {c.item_id for mo in mo_rows for c in mo.planned_components})

    # demand + supply keyed by (item_id, attr_key, size_token) — no location.
    demand: dict[tuple, dict] = defaultdict(lambda: {"total_required": 0.0, "contributions": []})
    supply: dict[tuple, dict] = defaultdict(lambda: {"total_incoming": 0.0, "contributions": [], "pos": []})

    needed_variant = await component_variants(db, mo_rows)
    for mo in mo_rows:
        completed = sum(float(c.qty_completed) for c in mo.completions if not c.rejected)
        outstanding = float(mo.qty) - completed
        if outstanding <= 0:
            continue  # nothing left to make → no remaining demand, no incoming

        tol = float(mo.bom.tolerance_percentage or 0) if mo.bom else 0.0
        # Size this MO is made at; a component inherits it only when the
        # component's own recipe is size-differentiated (SizeResolver decides).
        mo_token = token_from_snapshot(mo.bom_size_snapshot)

        # ── Demand: components this MO will still consume ──
        for comp in mo.planned_components:
            if not comp.percentage and not comp.qty:
                continue
            req = (outstanding * float(comp.percentage)) / 100 if comp.percentage else outstanding * float(comp.qty)
            if tol > 0:
                req *= (1 + tol / 100)
            attr_ids, shade_id = needed_variant(mo, comp)
            comp_token = sizes.component_token(comp.item_id, mo_token)
            key = (str(comp.item_id), stock_service._generate_variant_key(attr_ids, shade_id), comp_token)
            d = demand[key]
            d["item_id"] = comp.item_id
            d["attr_ids"] = attr_ids
            d["total_required"] += req
            d["contributions"].append(BookingDemandMO(
                mo_id=mo.id, mo_code=mo.code, mo_qty=float(mo.qty), required_qty=req,
            ))

        # ── Supply: this MO's own outstanding output is a scheduled receipt,
        # unless committed to a sales order (committed-supply rule) ──
        if _output_committed(mo, so_linked_prs):
            continue
        # Fold the FG shade into the supply key so it matches the color-tagged
        # on-hand variant_key rows (per-color netting).
        from app.services.stock_service import _generate_variant_key
        out_key = _generate_variant_key([str(v.id) for v in mo.attribute_values], getattr(mo, "color_id", None))
        skey = (str(mo.item_id), out_key, mo_token)
        s = supply[skey]
        s["total_incoming"] += outstanding
        s["contributions"].append(BookingSupplyMO(
            mo_id=mo.id, mo_code=mo.code, mo_qty=float(mo.qty), incoming_qty=outstanding,
        ))

    # ── Supply: open purchase order lines still to be received ──
    # Bought material has no size, so it lands in the generic "" bucket — the same
    # one an unsized component's demand nets in.
    from app.models.purchase import PurchaseOrder, PurchaseOrderLine
    po_lines = (await db.execute(
        select(PurchaseOrderLine, PurchaseOrder.po_number)
        .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderLine.purchase_order_id)
        .where(PurchaseOrder.status.notin_(("RECEIVED", "CANCELLED")))
        .options(selectinload(PurchaseOrderLine.attribute_values))
    )).all()
    for line, po_number in po_lines:
        outstanding = float(line.qty or 0) - float(line.qty_received or 0)
        if outstanding <= 0:
            continue
        key = (str(line.item_id), ",".join(sorted(str(v.id) for v in line.attribute_values)), "")
        s = supply[key]
        s["total_incoming"] += outstanding
        s["pos"].append(BookingSupplyPO(
            po_id=line.purchase_order_id, po_number=po_number, incoming_qty=outstanding,
        ))

    # ── Reserved: on-hand held for open sales orders ──
    # Seeds its own demand key when no MO demands the item, so reserved finished
    # goods are visible here rather than silently reducing a row that never shows.
    reserved: dict[tuple, float] = defaultdict(float)
    reserved_sos: dict[tuple, list] = defaultdict(list)
    res_rows = (await db.execute(
        select(
            StockReservation.item_id, StockReservation.variant_key,
            StockReservation.attribute_value_ids,
            StockReservation.qty, StockReservation.qty_released,
            StockReservation.sales_order_id, SalesOrder.po_number,
            BOMSize.size_id, BOMSize.label,
        )
        .join(SalesOrder, SalesOrder.id == StockReservation.sales_order_id)
        .outerjoin(BOMSize, BOMSize.id == StockReservation.bom_size_id)
        .where(
            StockReservation.status == "ACTIVE",
            SalesOrder.status.in_(OPEN_SO_STATUSES),
        )
    )).all()
    for iid, vkey, attr_ids, qty, released, so_id, po_number, size_id, size_label in res_rows:
        held = float(qty or 0) - float(released or 0)
        if held <= 0:
            continue
        key = (str(iid), vkey or "", sizes.token_for_size_id(size_id, size_label))
        reserved[key] += held
        reserved_sos[key].append(BookingReservedSO(
            sales_order_id=so_id, so_number=po_number or "", reserved_qty=held,
        ))
        if key not in demand:
            d = demand[key]
            d["item_id"] = iid
            # variant_key folds a color in as a trailing `c:<uuid>` token, which is
            # not an attribute value id — take the stored display list instead of
            # splitting the key, or the row renders a bogus chip.
            d["attr_ids"] = [str(a) for a in (attr_ids or [])]

    if not demand:
        return []

    # Display lookups: item code/name/uom.
    item_ids = {v["item_id"] for v in demand.values()}
    item_map = {i.id: i for i in (await db.execute(
        select(Item).filter(Item.id.in_(item_ids))
    )).scalars().all()}

    # Plant-wide on-hand per (item, variant, size), summed across ALL locations;
    # QC-rejected lot stock is physically present but never good/available.
    onhand_map = await onhand_size_rows(db, item_ids)

    # The generic "" pile is shared by every size of an (item, variant), so it is
    # handed out once — biggest need first — instead of being shown in full on each
    # row. Without this, two size rows each claim the same unsized stock and the
    # page promises it twice. Unallocated surplus in "" is deliberately not shown:
    # it belongs to no row's demand.
    onhand_row: dict[tuple, float] = {}
    by_variant: dict[tuple, list] = defaultdict(list)
    for key, data in demand.items():
        by_variant[(key[0], key[1])].append(key)
    for (item_id_str, attr_key), keys in by_variant.items():
        buckets = {
            tok: q for (iid, vk, tok), q in onhand_map.items()
            if iid == item_id_str and vk == attr_key
        }
        allocated = allocate_onhand(
            buckets, [(k[2], demand[k]["total_required"] + reserved.get(k, 0.0)) for k in keys]
        )
        for k, qty in zip(keys, allocated):
            onhand_row[k] = qty

    rows: list[BookingStockRow] = []
    variant_info = await stock_service.describe_variant_keys(db, {k[1] for k in demand})
    for key, data in demand.items():
        item_id_str, attr_key, size_tok = key
        vinfo = variant_info.get(attr_key, {})
        item = item_map.get(data["item_id"])
        on_hand = onhand_row.get(key, 0.0)
        sup = supply.get(key)
        incoming = sup["total_incoming"] if sup else 0.0
        required = data["total_required"]
        res_qty = reserved.get(key, 0.0)
        rows.append(BookingStockRow(
            variant_key=attr_key,
            item_id=data["item_id"],
            item_code=item.code if item else str(data["item_id"]),
            item_name=item.name if item else str(data["item_id"]),
            uom=item.uom if item else "",
            attribute_value_ids=[UUID(a) for a in data["attr_ids"]],
            size_label=sizes.label_for_token(size_tok),
            color_code=vinfo.get("color_code"),
            color_name=vinfo.get("color_name"),
            color_hex=vinfo.get("color_hex"),
            location_id=None,
            location_name="Plant-wide",
            qty_on_hand=on_hand,
            qty_required=required,
            qty_incoming=incoming,
            qty_reserved=res_qty,
            qty_net_free=on_hand + incoming - required - res_qty,
            demand_mos=data["contributions"],
            supply_mos=sup["contributions"] if sup else [],
            supply_pos=sup["pos"] if sup else [],
            reserved_sos=reserved_sos.get(key, []),
        ))

    return rows


async def _booking_rows_filtered(db: AsyncSession, search: Optional[str], category_id: Optional[str], user=None) -> list:
    """The cached booking rows narrowed by search and item category, each stamped
    with its item's category name, shortfalls first."""
    now = time.monotonic()
    if _booking_cache["rows"] is None:
        # Cold cache (first load / after restart): must compute synchronously.
        rows = await _recompute_booking_cache()
    else:
        rows = _booking_cache["rows"]
        # Serve the (possibly stale) cached rows now; if they are stale or past TTL,
        # kick off a single background recompute so the next request is fresh.
        if _booking_cache["stale"] or now - _booking_cache["at"] >= _BOOKING_TTL_SECONDS:
            _spawn_booking_refresh()

    if search:
        term = search.strip().lower()
        # Item and its shade, plus every order code the row shows: MOs consuming / producing it,
        # POs bringing it in, sales orders reserving it.
        rows = [r for r in rows if any(term in (c or "").lower() for c in (
            r.item_code, r.item_name, r.color_code, r.color_name,
            *(m.mo_code for m in r.demand_mos), *(m.mo_code for m in r.supply_mos),
            *(p.po_number for p in r.supply_pos), *(s.so_number for s in r.reserved_sos),
        ))]

    from app.models.category import Category
    item_cat: dict = {}
    item_ids = {r.item_id for r in rows}
    if item_ids:
        for iid, cid, cname in (await db.execute(
            select(Item.id, Item.category_id, Category.name)
            .outerjoin(Category, Category.id == Item.category_id)
            .where(Item.id.in_(item_ids))
        )).all():
            item_cat[iid] = (cid, cname)
    cats = {c.strip() for c in (category_id or "").split(",") if c.strip()}
    if cats:
        rows = [r for r in rows if str(item_cat.get(r.item_id, (None,))[0]) in cats]
    scope = await category_scope_ids(db, user)
    if scope is not None:
        rows = [r for r in rows if item_cat.get(r.item_id, (None,))[0] in scope or item_cat.get(r.item_id, (None,))[0] is None]
    # Copies — never mutate the cached rows in place.
    rows = [r.model_copy(update={"category_name": item_cat.get(r.item_id, (None, None))[1]}) for r in rows]

    # Shortfalls first (most actionable), then by item code.
    rows.sort(key=lambda r: (r.qty_net_free >= 0, r.item_code, r.size_label or ""))
    return rows


@router.get("/stock/availability", response_model=PaginatedBookingStockResponse)
async def get_stock_availability(
    location_id: Optional[str] = Query(None, description="Restrict to a single location"),
    search: Optional[str] = Query(None, description="Matches item code or name, or a demand/supply MO, supply PO or reserving sales order code"),
    category_id: Optional[str] = Query(None, description="Item category id, or comma-separated ids (a category plus its descendants)"),
    window: PageWindow = Depends(PageParams(default_size=50)),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("booking_stock.view", "stock_on_hand.view", "production_run.view")),
):
    """Booking-stock / material-availability view. See _compute_booking_rows for the
    netting logic. The ``location_id`` query param is retained for API compatibility
    but no longer scopes the result (netting is plant-wide/location-agnostic)."""
    rows = await _booking_rows_filtered(db, search, category_id, current_user)
    total = len(rows)
    # The page window is applied to an in-memory list here, not a select, so this
    # slices by hand instead of window.apply(). Uncapped (size=0) pins offset to 0,
    # so an open-ended slice is the whole set.
    end = None if window.limit is None else window.offset + window.limit
    return window.envelope(rows[window.offset:end], total)


@router.get("/stock/availability/export")
async def export_stock_availability(
    search: Optional[str] = Query(None),
    category_id: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("booking_stock.export")),
):
    """Booking Stock as an .xlsx — the whole filtered set, not the page."""
    rows = await _booking_rows_filtered(db, search, category_id, current_user)
    variant = await stock_service.describe_variant_keys(
        db, {stock_service._generate_variant_key([str(v) for v in r.attribute_value_ids], None) for r in rows}
    )

    def _variant(r) -> Optional[str]:
        info = variant.get(stock_service._generate_variant_key([str(v) for v in r.attribute_value_ids], None), {})
        return ", ".join(a["value"] for a in info.get("variant_attributes", [])) or None

    return xlsx_response(
        "Booking Stock",
        ["Item Code", "Item Name", "Category", "Variant", "Color", "Size", "UOM", "On Hand", "Required", "Incoming",
         "Reserved", "Net Free", "Demand MOs", "Supply MOs", "Supply POs", "Reserved Sales Orders"],
        ([
            r.item_code, r.item_name, r.category_name, _variant(r),
            " ".join(x for x in (r.color_code, r.color_name) if x) or None, r.size_label, r.uom,
            r.qty_on_hand, r.qty_required, r.qty_incoming, r.qty_reserved, r.qty_net_free,
            ", ".join(m.mo_code for m in r.demand_mos) or None,
            ", ".join(m.mo_code for m in r.supply_mos) or None,
            ", ".join(p.po_number for p in r.supply_pos) or None,
            ", ".join(s.so_number for s in r.reserved_sos) or None,
        ] for r in rows),
        "booking-stock",
    )


# Ledger rows that are material used up by production, not moved: a production
# log's component draw (MO/WO) and a packing order's packaging materials.
_USAGE_REF_TYPES = ("Manufacturing Order", "Work Order", "PACKING_MATERIAL")
# With a location picked, everything leaving it counts except stock arriving from
# outside the plant and count corrections — those are neither usage nor moves.
_NOT_OUTFLOW_REF_TYPES = (
    "Goods Receipt", "Receipt Void", "Lot Opening", "LEGACY_OPENING",
    "manual", "adjustment", "MEASURE_VAR", "Beam Leftover Variance",
)
# Rows that undo an earlier outflow: a reversed transfer, a voided production log,
# a beam taken back off the loom.
_RETURN_REF_TYPES = ("Transfer Reversal", "Log Void", "Beam Dismount")


async def _material_usage_rows(
    db: AsyncSession, month: Optional[str], tz: str, search: Optional[str], category_id: Optional[str], user,
    location_id: Optional[str] = None,
) -> tuple[str, list[dict]]:
    """Per item: stock on hand, open PO qty and open-MO requirement as of now, plus
    what production used in `month` (YYYY-MM, the viewer's local calendar month).

    Usage is the draws production logs made, net of voided logs. Required is Booking
    Stock's demand (outstanding component need of every ongoing MO), so the two
    screens can't disagree. With no category picked, items with nothing in any
    column are left out — otherwise every item master row would list as zeros.

    With `location_id` (a location plus its descendants, comma-separated), Stock is
    what sits there and Used is what left it in the month: production draws made
    there, plus stock transferred or staged out of it, net of what came back. A move
    between two bins inside the location nets to zero, and stock moved in from
    elsewhere is not negative usage. Open PO and Required stay plant-wide.
    """
    from datetime import timedelta, timezone
    from sqlalchemy import or_, and_, case, String
    from app.models.category import Category
    from app.models.purchase import PurchaseOrderLine
    from app.models.stock_ledger import StockLedger

    zone = zone_or_400(tz)
    now = datetime.now(zone)
    try:
        y, m = (int(x) for x in (month or f"{now.year}-{now.month}").split("-"))
        start = datetime(y, m, 1, tzinfo=zone)
    except ValueError:
        raise HTTPException(status_code=400, detail="month must be YYYY-MM")
    end = (start + timedelta(days=32)).replace(day=1)
    # The ledger stores naive UTC.
    start_utc, end_utc = (d.astimezone(timezone.utc).replace(tzinfo=None) for d in (start, end))

    q = select(Item.id, Item.code, Item.name, Item.uom, Category.name.label("category_name")) \
        .outerjoin(Category, Category.id == Item.category_id)
    cats = [c.strip() for c in (category_id or "").split(",") if c.strip()]
    if cats:
        q = q.where(Item.category_id.in_([_uuid.UUID(c) for c in cats]))
    if search:
        like = f"%{search}%"
        q = q.where(or_(Item.code.ilike(like), Item.name.ilike(like)))
    scope = category_scope_clause(Item.category_id, await category_scope_ids(db, user))
    if scope is not None:
        q = q.where(scope)
    items = (await db.execute(q)).all()
    ids = [i.id for i in items]
    if not ids:
        return f"{y:04d}-{m:02d}", []

    locs = [_uuid.UUID(c.strip()) for c in (location_id or "").split(",") if c.strip()]
    on_hand = dict((await db.execute(
        select(StockBalance.item_id, func.sum(StockBalance.qty))
        .where(StockBalance.item_id.in_(ids), *([StockBalance.location_id.in_(locs)] if locs else []))
        .group_by(StockBalance.item_id)
    )).all())
    po_open = dict((await db.execute(
        select(PurchaseOrderLine.item_id, func.sum(PurchaseOrderLine.qty - PurchaseOrderLine.qty_received))
        .join(PurchaseOrder, PurchaseOrder.id == PurchaseOrderLine.purchase_order_id)
        .where(
            PurchaseOrderLine.item_id.in_(ids),
            PurchaseOrder.status.notin_(("RECEIVED", "CANCELLED")),
            PurchaseOrderLine.qty > PurchaseOrderLine.qty_received,
        ).group_by(PurchaseOrderLine.item_id)
    )).all())
    # A draw is negative; voiding its log posts it back positive under "Log Void".
    used = dict((await db.execute(
        select(StockLedger.item_id, -func.sum(StockLedger.qty_change))
        .where(
            StockLedger.item_id.in_(ids),
            StockLedger.created_at >= start_utc, StockLedger.created_at < end_utc,
            or_(
                and_(StockLedger.reference_type.in_(_USAGE_REF_TYPES), StockLedger.qty_change < 0),
                and_(StockLedger.reference_type == "Log Void", StockLedger.qty_change > 0),
            ),
        ).group_by(StockLedger.item_id)
    )).all()) if not locs else {}
    if locs:
        # Out of a location: net each movement's legs inside it, so a move between
        # two of its bins sums to 0 and a move or consumption out of it to -qty —
        # transfers, staging, beam mounts, QC rejects, disposals, packing, picking and
        # production draws alike. A transfer is keyed by its group, the rest by type +
        # reference (the work order, loom, lot or document both legs share).
        kind = case(
            (StockLedger.reference_type == "Staging On Line", "Staging"),
            else_=StockLedger.reference_type,
        )
        key = func.coalesce(func.cast(StockLedger.transfer_group_id, String), StockLedger.reference_id)
        for item_id, k, net in (await db.execute(
            select(StockLedger.item_id, kind, func.sum(StockLedger.qty_change))
            .where(
                StockLedger.item_id.in_(ids), StockLedger.location_id.in_(locs),
                StockLedger.created_at >= start_utc, StockLedger.created_at < end_utc,
                StockLedger.reference_type.notin_(_NOT_OUTFLOW_REF_TYPES),
            ).group_by(StockLedger.item_id, kind, key)
        )).all():
            net = float(net)
            if k in _RETURN_REF_TYPES:
                # Undoing an outflow puts stock back (+); undoing an inflow (-) is not usage.
                used[item_id] = float(used.get(item_id) or 0) - max(net, 0.0)
            else:
                # A net inflow (moved in, produced here, or more returned than staged
                # this month) is not negative usage.
                used[item_id] = float(used.get(item_id) or 0) + max(-net, 0.0)
    required: dict = {}
    for r in await booking_rows_cached():
        required[r.item_id] = required.get(r.item_id, 0.0) + float(r.qty_required)

    rows = []
    for i in items:
        row = {
            "item_id": str(i.id), "item_code": i.code, "item_name": i.name, "uom": i.uom,
            "category_name": i.category_name,
            "qty_on_hand": float(on_hand.get(i.id) or 0),
            "qty_po_open": float(po_open.get(i.id) or 0),
            # A return of an earlier month's outflow (a log voided, a beam dismounted
            # after month end) offsets this month's usage but never reads as negative.
            "qty_used": max(float(used.get(i.id) or 0), 0.0),
            "qty_required": float(required.get(i.id) or 0),
        }
        if cats or any(row[k] for k in ("qty_on_hand", "qty_po_open", "qty_used", "qty_required")):
            rows.append(row)
    rows.sort(key=lambda r: r["item_code"] or "")
    return f"{y:04d}-{m:02d}", rows


@router.get("/stock/material-usage")
async def get_material_usage(
    month: Optional[str] = Query(None, description="YYYY-MM; defaults to the current month"),
    tz: str = Query("Asia/Jakarta", description="Timezone whose calendar month is meant"),
    search: Optional[str] = Query(None, description="Item code or name contains"),
    category_id: Optional[str] = Query(None, description="Item category id, or comma-separated ids (a category plus its descendants)"),
    location_id: Optional[str] = Query(None, description="Location id, or comma-separated ids (a location plus its descendants): stock there and usage out of it"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("material_usage.view")),
):
    """Material Usage report: stock, open PO and open-MO requirement now, and the
    month's production usage, per item — the legacy pemakaian stock report."""
    month_key, rows = await _material_usage_rows(db, month, tz, search, category_id, current_user, location_id)
    return {"month": month_key, "rows": rows}


@router.get("/stock/material-usage/export")
async def export_material_usage(
    month: Optional[str] = Query(None),
    tz: str = Query("Asia/Jakarta"),
    search: Optional[str] = Query(None),
    category_id: Optional[str] = Query(None),
    location_id: Optional[str] = Query(None),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("material_usage.export")),
):
    month_key, rows = await _material_usage_rows(db, month, tz, search, category_id, current_user, location_id)
    return xlsx_response(
        "Material Usage",
        ["Item Code", "Item Name", "Category", "UOM", "Stock", "Open PO", f"{'Out' if location_id else 'Used'} {month_key}", "Required (open MOs)"],
        ([r["item_code"], r["item_name"], r["category_name"], r["uom"],
          r["qty_on_hand"], r["qty_po_open"], r["qty_used"], r["qty_required"]] for r in rows),
        f"material-usage-{month_key}",
    )


@router.post("/stock/balances/rebuild")
def rebuild_stock_balances(db: Session = Depends(get_db), current_user: User = Depends(get_current_admin)):
    """Recompute the materialized StockBalance table from the StockLedger.

    StockBalance is only rebuilt at startup; if the ledger and the summary drift
    (long-running service, out-of-band ledger writes), this lets an operator
    resync on demand without a restart. Sync endpoint — sync_stock_balances
    takes a sync Session.
    """
    from app.db.init_db import sync_stock_balances
    sync_stock_balances(db)
    db.add(AuditLog(user_id=current_user.id, action="REBUILD", entity_type="StockBalance", entity_id="all", details="Rebuilt stock balances from ledger"))
    db.commit()
    return {"status": "success", "message": "Stock balances rebuilt from ledger"}
