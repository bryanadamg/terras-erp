from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Query
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import IntegrityError
from sqlalchemy import select, func, or_
from sqlalchemy.orm import selectinload, joinedload
from pathlib import Path
import shutil, os, re, uuid as _uuid
from app.db.session import get_async_db
from app.models.bom import BOM, BOMLine, BOMOperation, BOMSize, bom_values, bom_line_values
from app.models.size import Size
from app.models.item import Item
from app.models.location import Location
from app.models.routing import WorkCenter
from app.models.manufacturing import ManufacturingOrder
from app.models.production_run import PRBomEntry, PRBomEntrySize, ProductionRun
from app.schemas import BOMCreate, BOMUpdate, BOMResponse, BOMLookupResponse, BOMSummaryPageResponse, BOMTreeResponse, SizeResponse, BOMAutomatorProfileCreate, BOMAutomatorProfileResponse, BOMCodeResolveRequest, BOMCodeResolveResponse, BOMItemLookupRequest, BOMItemLookupResponse, BOMItemLookupEntry, BOMUsageResponse
from app.models.auth import User, BOMAutomatorProfile
from app.api.auth import get_current_user, require_permission, require_any_permission
from app.services import audit_service, stock_service, work_center_service
from app.services.mrp_service import _bom_combo_value_ids, _combo_attr_id, _line_combo_value_ids, active_boms_by_item, boms_with_lines, pick_sub_bom
from app.models.attribute import AttributeValue
from app.core.ws_manager import manager
from app.core.pagination import PageParams, PageWindow
from app.core.uploads import upload_ext, IMAGE_EXTS, DOCUMENT_EXTS

router = APIRouter()


async def _sync_beam_ends(db: AsyncSession, bom: BOM) -> None:
    """For beam BOMs, write bom.qty → item.ends (the warp-ends/utas count).

    A BOM is treated as a beam when its produced item is in the 'beam' category
    OR its work center (or that center's parent group) is of center_type BEAMING.
    The work-center path covers items created inline during BOM creation that have
    no category yet (e.g. auto-generated BOMs)."""
    is_beam = False
    if bom.work_center_id:
        wc = (await db.execute(select(WorkCenter).filter(WorkCenter.id == bom.work_center_id))).scalars().first()
        if wc:
            if (wc.center_type or '').upper() == 'BEAMING':
                is_beam = True
            else:
                # Walk the whole ancestor chain: with the optional GROUP tier the
                # BEAMING type node can be two hops up, not one.
                for anc in await work_center_service.ancestors(db, wc.id):
                    if (anc.center_type or '').upper() == 'BEAMING':
                        is_beam = True
                        break

    result = await db.execute(
        select(Item).options(joinedload(Item.category)).filter(Item.id == bom.item_id)
    )
    item = result.scalars().first()
    if not item:
        return
    if not is_beam and item.category and item.category.name.lower() == 'beam':
        is_beam = True
    if is_beam:
        # Only the recipe other parents get speaks for the item: a copy saved for one
        # parent would otherwise change the warp ends of every beam of this item.
        combo_attr = await _combo_attr_id(db)
        boms = (await active_boms_by_item(db, [bom.item_id])).get(bom.item_id)
        standard = pick_sub_bom(boms, _bom_combo_value_ids(bom, combo_attr), combo_attr)
        if not standard or standard.id != bom.id:
            return
        item.ends = int(bom.qty)
        await db.commit()


async def _resolve_line_refs(db: AsyncSession, lines: list) -> tuple[dict, dict]:
    """Bulk-resolve material items (by code) and source locations (by code) for a
    set of BOM lines in one query each, returning code→row maps. Avoids the per-line
    N+1 that a 50-line BOM otherwise incurs on create/update."""
    codes = {l.item_code for l in lines if l.item_code}
    loc_codes = {l.source_location_code for l in lines if getattr(l, "source_location_code", None)}
    material_map: dict = {}
    if codes:
        rows = await db.execute(select(Item).filter(Item.code.in_(codes)))
        material_map = {m.code: m for m in rows.scalars().all()}
    location_map: dict = {}
    if loc_codes:
        rows = await db.execute(select(Location).filter(Location.code.in_(loc_codes)))
        location_map = {loc.code: loc for loc in rows.scalars().all()}
    return material_map, location_map


async def _check_pinned_boms(db: AsyncSession, lines: list, material_map: dict) -> None:
    """A line may only pin a BOM that makes the line's own item."""
    ids = {l.sub_bom_id for l in lines if l.sub_bom_id}
    if not ids:
        return
    made = dict((await db.execute(select(BOM.id, BOM.item_id).where(BOM.id.in_(ids)))).tuples().all())
    for l in lines:
        material = material_map.get(l.item_code)
        if l.sub_bom_id and material and made.get(l.sub_bom_id) != material.id:
            raise HTTPException(
                status_code=422,
                detail=f"The BOM chosen for '{l.item_code}' no longer exists or makes a different item. Reopen this BOM and try again.",
            )


def _size_key(sz) -> str:
    """A size's identity within its BOM: the master size, else the typed label."""
    return str(sz.size_id) if sz.size_id else (sz.label or "")


def _has_measurement(sz) -> bool:
    return any(v is not None for v in (sz.target_measurement, sz.measurement_min, sz.measurement_max))


async def _check_sizes_removable(db: AsyncSession, sizes: list) -> None:
    """A production run keeps its qty per size on the BOM's own size row, so that row can't go."""
    used = (await db.execute(
        select(PRBomEntrySize.bom_size_id, ProductionRun.code)
        .join(PRBomEntry, PRBomEntry.id == PRBomEntrySize.pr_bom_entry_id)
        .join(ProductionRun, ProductionRun.id == PRBomEntry.pr_id)
        .where(PRBomEntrySize.bom_size_id.in_([sz.id for sz in sizes]))
        .order_by(ProductionRun.code)
    )).all() if sizes else []
    if used:
        size_id, run = used[0]
        sz = next(s for s in sizes if s.id == size_id)
        raise HTTPException(
            status_code=400,
            detail=f"Size {sz.size_name or sz.label} can't be removed: production run {run} was planned with it. Put its measurements back to save the other changes.",
        )


def _uploaded_file(url: str | None) -> str | None:
    """A BOM saved as a copy keeps the original's photo and design file; anything that
    isn't one of our own uploads is dropped.
    ponytail: shares the file, so re-uploading on the original shows on the copy until the
    copy gets its own. Copy the file if that ever confuses anyone."""
    return url if url and url.startswith("/static/boms/") else None


def _validate_line_percentages(lines: list) -> None:
    if not lines:
        return
    if any((l.percentage or 0) == 0 for l in lines):
        raise HTTPException(status_code=422, detail="All BOM lines must have a non-zero percentage.")
    total = sum(float(l.percentage or 0) for l in lines)
    # Percentages are kept to two decimals, so each may be off by 0.005: three equal
    # parts are 33.33 each. Mirrored by `sumsTo100` in the designer.
    if abs(total - 100.0) > max(0.01, 0.005 * len(lines)) + 1e-6:
        raise HTTPException(status_code=422, detail=f"BOM line percentages must sum to 100% (got {total:.2f}%).")


def _validate_steps_assigned(operations: list, lines: list) -> None:
    """L2 rule: when a BOM defines routing operations, every material line must be
    allocated to a step (bom_operation_sequence). Per-operation staging/consumption
    depends on it, so an unassigned line is blocked."""
    if not operations or not lines:
        return
    valid_seqs = {op.sequence for op in operations if (op.operation_id is not None or op.work_center_id is not None)}
    if not valid_seqs:
        return
    missing = [
        (l.item_code or "?") for l in lines
        if l.bom_operation_sequence is None or l.bom_operation_sequence not in valid_seqs
    ]
    if missing:
        raise HTTPException(
            status_code=422,
            detail=f"Every material must be assigned to a routing step when the BOM has operations. Unassigned: {', '.join(missing)}",
        )


@router.get("/sizes", response_model=list[SizeResponse])
async def get_sizes(db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_any_permission("bom.view", "manufacturing_order.view", "production_run.view", "work_order.view"))):
    result = await db.execute(select(Size).order_by(Size.sort_order))
    return result.scalars().all()

@router.post("/boms/lookup-by-items", response_model=BOMItemLookupResponse)
async def lookup_boms_by_items(
    payload: BOMItemLookupRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("bom.view", "manufacturing_order.view", "production_run.view", "work_order.view")),
):
    """Existing BOMs per item code, regardless of pagination.

    The designer's `existingBOMs` prop is one page of /boms/summary filtered to root
    BOMs, so it can't see the BOM of an item that is a component elsewhere — exactly
    the shared sub-assemblies (beams, greige) whose recipe is reused across variants.

    ALL active BOMs are returned for each item, the one orders use first — an item legitimately owns
    several (one per combo, plus possibly a combo-less one shared across every
    variant). The caller picks by variant; collapsing to one here would make a
    RED greige recipe get silently reused for BLUE.

    `used_by` names the active BOMs that get each recipe, resolved line by line with
    the explosion's own rule, so the designer can ask before changing a shared one.
    """
    codes = [c for c in payload.item_codes if c]
    if not codes:
        return BOMItemLookupResponse(matches=[])

    item_ids = list((await db.execute(select(Item.id).where(Item.code.in_(codes)))).scalars())
    by_item = await active_boms_by_item(db, item_ids, with_item=True)
    combo_attr = await _combo_attr_id(db)
    used_by: dict = {}
    for line in (await db.execute(
        select(BOMLine)
        .join(BOM, BOM.id == BOMLine.bom_id)
        .options(selectinload(BOMLine.attribute_values), joinedload(BOMLine.bom))
        .where(BOMLine.item_id.in_(item_ids), BOM.active.is_(True))
        .order_by(BOM.code)
    )).scalars():
        used = pick_sub_bom(by_item.get(line.item_id), _line_combo_value_ids(line, combo_attr), combo_attr, line.sub_bom_id)
        if used and used.id != line.bom_id:
            used_by.setdefault(used.id, {})[line.bom_id] = line.bom.code

    return BOMItemLookupResponse(matches=[
        BOMItemLookupEntry(
            item_code=bom.item.code,
            bom_id=bom.id,
            bom_code=bom.code,
            attribute_value_ids=[v.id for v in bom.attribute_values],
            used_by=[{"id": pid, "code": code} for pid, code in used_by.get(bom.id, {}).items()],
        )
        for boms in by_item.values() for bom in boms
    ])


_CODE_TAIL = re.compile(r"^(?P<base>.*?)(?P<sep>[-_/ ]?)(?P<counter>\d+)$")


@router.post("/boms/resolve-codes", response_model=BOMCodeResolveResponse)
async def resolve_bom_codes(
    payload: BOMCodeResolveRequest,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    """Return a free BOM code for each desired code.

    The BOM designer can only dedup against the page of BOMs it has loaded
    (`/boms/summary`, which is paginated and root-only by default), so any
    sub-BOM code it generates is invisible to it and collides on save. The
    server owns `bom.code` uniqueness, so it resolves the counters: a taken
    code has its trailing numeric segment incremented (same zero padding)
    until free. Codes already claimed earlier in the same batch are treated
    as taken, so a tree that repeats a code still gets distinct ones.
    """
    taken: set[str] = set()
    if payload.codes:
        # One query for every code sharing a base, not one per code.
        bases = set()
        for code in payload.codes:
            m = _CODE_TAIL.match(code or "")
            bases.add(m.group("base") if m else (code or ""))
        # autoescape: BOM codes may contain `_`/`%`, which are LIKE wildcards.
        conditions = [BOM.code.startswith(b, autoescape=True) for b in bases if b]
        if conditions:
            rows = await db.execute(select(BOM.code).where(or_(*conditions)))
            taken = {c for (c,) in rows.all()}

    resolved: dict[str, str] = {}
    for code in payload.codes:
        if code in resolved:
            continue
        candidate = code
        if candidate in taken:
            m = _CODE_TAIL.match(code or "")
            if m:
                base, sep, counter = m.group("base"), m.group("sep"), m.group("counter")
                width, n = len(counter), int(counter)
            else:
                base, sep, width, n = code, "-", 5, 0
            while candidate in taken:
                n += 1
                candidate = f"{base}{sep}{str(n).zfill(width)}"
        resolved[code] = candidate
        taken.add(candidate)
    return BOMCodeResolveResponse(resolved=resolved)


@router.post("/boms", response_model=BOMResponse)
async def create_bom(payload: BOMCreate, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_permission('bom.create'))):
    _validate_line_percentages(payload.lines)
    _validate_steps_assigned(payload.operations, payload.lines)

    # 1. Resolve Produced Item
    result = await db.execute(select(Item).filter(Item.code == payload.item_code))
    item = result.scalars().first()
    if not item:
        raise HTTPException(status_code=404, detail=f"Produced item '{payload.item_code}' not found")
    
    # 2. Check if BOM code exists
    result = await db.execute(select(BOM).filter(BOM.code == payload.code))
    if result.scalars().first():
        raise HTTPException(status_code=400, detail="BOM Code already exists")

    # 3. Create BOM Header
    bom = BOM(
        code=payload.code,
        description=payload.description,
        item_id=item.id,
        qty=payload.qty,
        tolerance_percentage=payload.tolerance_percentage,
        overdelivery_tolerance_percentage=payload.overdelivery_tolerance_percentage,
        kerapatan_picks=payload.kerapatan_picks,
        kerapatan_unit=payload.kerapatan_unit,
        sisir_no=payload.sisir_no,
        pemakaian_obat=payload.pemakaian_obat,
        pembuatan_sample_oleh=payload.pembuatan_sample_oleh,
        sample_photo_url=_uploaded_file(payload.sample_photo_url),
        design_file_url=_uploaded_file(payload.design_file_url),
        customer_id=payload.customer_id,
        work_center_id=payload.work_center_id,
        size_mode=payload.size_mode,
        berat_bahan_mateng=payload.berat_bahan_mateng,
        berat_bahan_mentah_pelesan=payload.berat_bahan_mentah_pelesan,
        mesin_lebar=payload.mesin_lebar,
        mesin_panjang_tulisan=payload.mesin_panjang_tulisan,
        mesin_panjang_tarikan=payload.mesin_panjang_tarikan,
        mesin_panjang_tarikan_bandul_1kg=payload.mesin_panjang_tarikan_bandul_1kg,
        mesin_panjang_tarikan_bandul_9kg=payload.mesin_panjang_tarikan_bandul_9kg,
        celup_lebar=payload.celup_lebar,
        celup_panjang_tulisan=payload.celup_panjang_tulisan,
        celup_panjang_tarikan=payload.celup_panjang_tarikan,
        celup_panjang_tarikan_bandul_1kg=payload.celup_panjang_tarikan_bandul_1kg,
        celup_panjang_tarikan_bandul_9kg=payload.celup_panjang_tarikan_bandul_9kg,
    )
    
    if payload.attribute_value_ids:
        result = await db.execute(select(AttributeValue).filter(AttributeValue.id.in_(payload.attribute_value_ids)))
        vals = result.scalars().all()
        bom.attribute_values = vals

    db.add(bom)
    await db.flush()

    # 4. Create BOM Sizes
    for size_entry in payload.sizes:
        if size_entry.target_measurement is None and size_entry.measurement_min is None and size_entry.measurement_max is None:
            continue
        bom_size = BOMSize(
            bom_id=bom.id,
            size_id=size_entry.size_id,
            label=size_entry.label,
            target_measurement=size_entry.target_measurement,
            measurement_min=size_entry.measurement_min,
            measurement_max=size_entry.measurement_max,
        )
        db.add(bom_size)

    # 5. Create BOM Operations first so lines can reference them by sequence
    seq_to_op_id: dict[int, any] = {}
    for op in payload.operations:
        if op.work_center_id is None and op.operation_id is None:
            continue
        bom_op = BOMOperation(
            bom_id=bom.id,
            operation_id=op.operation_id,
            work_center_id=op.work_center_id,
            sequence=op.sequence,
            time_minutes=op.time_minutes,
        )
        db.add(bom_op)
        seq_to_op_id[op.sequence] = bom_op

    await db.flush()

    # 6. Create BOM Lines
    # Bulk-resolve all material items + source locations up front (one query each)
    # instead of a SELECT per line — a 50-line BOM was 50+ sequential round-trips.
    material_map, location_map = await _resolve_line_refs(db, payload.lines)
    await _check_pinned_boms(db, payload.lines, material_map)
    for line in payload.lines:
        material = material_map.get(line.item_code)
        if not material:
            raise HTTPException(status_code=404, detail=f"Material item '{line.item_code}' not found")

        resolved_op = seq_to_op_id.get(line.bom_operation_sequence) if line.bom_operation_sequence is not None else None
        bom_line = BOMLine(
            bom_id=bom.id,
            item_id=material.id,
            qty=line.qty,
            percentage=line.percentage,
            bom_operation_id=resolved_op.id if resolved_op else None,
            is_decoupling_point=line.is_decoupling_point,
            sub_bom_id=line.sub_bom_id,
        )

        if line.source_location_code:
            loc = location_map.get(line.source_location_code)
            if not loc:
                raise HTTPException(status_code=404, detail=f"Source Location '{line.source_location_code}' not found")
            bom_line.source_location_id = loc.id

        if line.attribute_value_ids:
            result = await db.execute(select(AttributeValue).filter(AttributeValue.id.in_(line.attribute_value_ids)))
            vals = result.scalars().all()
            bom_line.attribute_values = vals

        db.add(bom_line)

    try:
        await db.commit()
    except IntegrityError:
        # Lost a race on bom.code between the check above and the commit.
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"BOM Code '{payload.code}' already exists")

    # Re-fetch with FULL eager loading for serialization
    result = await db.execute(
        select(BOM)
        .options(
            joinedload(BOM.item),
            joinedload(BOM.customer),
            joinedload(BOM.work_center),
            selectinload(BOM.attribute_values),
            selectinload(BOM.lines).joinedload(BOMLine.item),
            selectinload(BOM.lines).selectinload(BOMLine.attribute_values),
            selectinload(BOM.operations),
            selectinload(BOM.sizes).joinedload(BOMSize.size),
        )
        .filter(BOM.id == bom.id)
    )
    refresh_bom = result.scalars().first()

    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="CREATE",
        entity_type="BOM",
        entity_id=str(refresh_bom.id),
        details=f"Created BOM {refresh_bom.code} for {item.code}",
        changes=audit_service.added(payload.model_dump())
    )

    await _sync_beam_ends(db, bom)

    await manager.broadcast({"type": "BOM_UPDATE", "action": "CREATE", "bom_id": str(refresh_bom.id), "code": refresh_bom.code})

    refresh_bom.attribute_value_ids = [v.id for v in refresh_bom.attribute_values]
    for bl in refresh_bom.lines:
        bl.attribute_value_ids = [v.id for v in bl.attribute_values]

    return refresh_bom

def _uuid_list(raw: str | None) -> list[_uuid.UUID]:
    out = []
    for part in (raw or "").split(","):
        try:
            out.append(_uuid.UUID(part.strip()))
        except ValueError:
            continue
    return out


def _bom_filters(ids: str | None, item_ids: str | None, search: str | None) -> list:
    """WHERE clauses shared by /boms and /boms/lookup.

    `ids` and `item_ids` select together (a BOM matching either is returned): the
    manufacturing screens ask for "the recipes these orders use, plus every recipe
    of these component items" in one call. `search` narrows that, or the whole
    table, for a picker.
    """
    where = []
    id_list, item_list = _uuid_list(ids), _uuid_list(item_ids)
    if ids is not None or item_ids is not None:
        where.append(or_(BOM.id.in_(id_list), BOM.item_id.in_(item_list)))
    if search:
        like = f"%{search}%"
        where.append(or_(
            BOM.code.ilike(like),
            BOM.item_id.in_(select(Item.id).where(or_(Item.code.ilike(like), Item.name.ilike(like)))),
        ))
    return where


@router.get("/boms", response_model=list[BOMResponse])
async def get_boms(
    skip: int = 0,
    limit: int | None = None,
    ids: str | None = Query(None, description="Comma-separated BOM ids"),
    item_ids: str | None = Query(None, description="Comma-separated produced-item ids — every BOM of those items"),
    search: str | None = Query(None, description="BOM code, or produced item code/name"),
    active: bool | None = Query(None, description="true: in use only, false: archived only"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("bom.view", "manufacturing_order.view", "production_run.view", "work_order.view")),
):
    """Full nested BOMs (lines, operations, sizes), fetched by id, by produced item,
    or by search. Screens ask for the recipes they show — never the whole table,
    which is tens of MB once the legacy BOMs are migrated. An unfiltered call still
    returns everything (tests and scripts); the BOM page's list is /boms/summary."""
    query = select(BOM).options(
        joinedload(BOM.item),
        joinedload(BOM.customer),
        joinedload(BOM.work_center),
        selectinload(BOM.attribute_values),
        selectinload(BOM.lines).joinedload(BOMLine.item),
        selectinload(BOM.lines).selectinload(BOMLine.attribute_values),
        selectinload(BOM.operations),
        selectinload(BOM.sizes).joinedload(BOMSize.size),
    ).where(*_bom_filters(ids, item_ids, search))
    if active is not None:
        query = query.where(BOM.active.is_(active))
    query = query.order_by(BOM.created_at.desc()).offset(skip)
    if limit is not None:
        query = query.limit(limit)

    result = await db.execute(query)
    items_list = result.unique().scalars().all()
    
    for item in items_list:
        item.attribute_value_ids = [v.id for v in item.attribute_values]
        for bl in item.lines:
            bl.attribute_value_ids = [v.id for v in bl.attribute_values]
    return items_list

@router.get("/boms/lookup", response_model=list[BOMLookupResponse])
async def get_boms_lookup(
    ids: str | None = Query(None, description="Comma-separated BOM ids"),
    item_ids: str | None = Query(None, description="Comma-separated produced-item ids — every BOM of those items"),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission(
        "bom.view", "manufacturing_order.view", "production_run.view", "work_order.view",
        "sales_order.view", "sales_order.create_pr",
    )),
):
    """Slim BOM lookup: id/code/item/attrs/sizes only, no lines/operations.

    For consumers that .find()/.filter() BOMs by (item_id, attribute_value_ids)
    or need the size dropdown but never read routing/materials — e.g. the Sales
    Order line form's BOM auto-match, which asks for the items on screen.
    """
    query = select(BOM).options(
        selectinload(BOM.attribute_values),
        selectinload(BOM.sizes).joinedload(BOMSize.size),
    ).where(*_bom_filters(ids, item_ids, None))
    result = await db.execute(query.order_by(BOM.created_at.desc()))
    rows = result.scalars().all()
    for b in rows:
        b.attribute_value_ids = [v.id for v in b.attribute_values]
    return rows

@router.get("/boms/summary", response_model=BOMSummaryPageResponse)
async def get_boms_summary(
    search: str = Query(""),
    root_only: bool = Query(False),
    active: bool | None = Query(None, description="true: in use only, false: archived only"),
    window: PageWindow = Depends(PageParams(default_size=50)),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("bom.view", "manufacturing_order.view", "production_run.view", "work_order.view")),
):
    """Paginated lightweight BOM list for the BOM page.

    Returns full headers + lines + sizes, but collapses `operations` to a count.
    Supports server-side search (BOM code, item code/name, component item code) and root_only filtering.
    Other domains (manufacturing/MES/sales) still use `/boms`.
    """
    # Sub-BOMs: item_ids that appear as components in any BOM line
    sub_item_ids_sq = select(BOMLine.item_id).distinct().scalar_subquery()

    # Build WHERE conditions
    where = []
    if search:
        # BOM code, produced item code/name, or a component's code/name at any
        # depth ("where is yarn X used"): the CTE walks up from the BOMs listing
        # X to every BOM whose line is an item those BOMs make, so with root_only
        # a raw material lists its finished goods. UNION drops repeats, so a
        # cyclic BOM can't loop. IN-subqueries so count and page need no join.
        like = f"%{search}%"
        item_ids = select(Item.id).where(or_(Item.code.ilike(like), Item.name.ilike(like)))
        used_in = select(BOMLine.bom_id).where(BOMLine.item_id.in_(item_ids)).cte("used_in", recursive=True)
        used_in = used_in.union(
            select(BOMLine.bom_id)
            .join(BOM, BOM.item_id == BOMLine.item_id)
            .join(used_in, used_in.c.bom_id == BOM.id)
        )
        where.append(or_(
            BOM.code.ilike(like),
            BOM.item_id.in_(item_ids),
            BOM.id.in_(select(used_in.c.bom_id)),
        ))
    if root_only:
        where.append(BOM.item_id.not_in(sub_item_ids_sq))
    if active is not None:
        where.append(BOM.active.is_(active))

    count_q = select(func.count(BOM.id))
    if where:
        count_q = count_q.where(*where)
    total: int = (await db.execute(count_q)).scalar_one()

    # Data query
    query = select(BOM).options(
        joinedload(BOM.item),
        joinedload(BOM.customer),
        joinedload(BOM.work_center),
        selectinload(BOM.lines).joinedload(BOMLine.item),
        selectinload(BOM.sizes).joinedload(BOMSize.size),
    )
    if where:
        query = query.where(*where)
    result = await db.execute(window.apply(query.order_by(BOM.created_at.desc())))
    boms = result.unique().scalars().all()

    if not boms:
        return window.envelope([], total)

    bom_ids = [b.id for b in boms]
    line_ids = [l.id for b in boms for l in b.lines]

    bom_attr_map: dict = {}
    rows = await db.execute(
        select(bom_values.c.bom_id, bom_values.c.attribute_value_id).where(bom_values.c.bom_id.in_(bom_ids))
    )
    for bid, vid in rows.all():
        bom_attr_map.setdefault(bid, []).append(vid)

    line_attr_map: dict = {}
    if line_ids:
        rows = await db.execute(
            select(bom_line_values.c.bom_line_id, bom_line_values.c.attribute_value_id).where(bom_line_values.c.bom_line_id.in_(line_ids))
        )
        for lid, vid in rows.all():
            line_attr_map.setdefault(lid, []).append(vid)

    op_counts: dict = {}
    rows = await db.execute(
        select(BOMOperation.bom_id, func.count(BOMOperation.id)).where(BOMOperation.bom_id.in_(bom_ids)).group_by(BOMOperation.bom_id)
    )
    for bid, cnt in rows.all():
        op_counts[bid] = cnt

    # Compute is_root: item_id not used as a component in any BOM line. Scope the
    # scan to just this page's produced items (was pulling EVERY component item_id
    # in the DB on every page request).
    page_item_ids = {b.item_id for b in boms}
    component_rows = await db.execute(
        select(BOMLine.item_id).distinct().where(BOMLine.item_id.in_(page_item_ids))
    )
    component_item_ids = {r[0] for r in component_rows.all()}

    # Default / alternate, for components only: a finished good's recipe is picked on the run.
    combo_attr = await _combo_attr_id(db)
    roles: dict = {}
    for item_boms in (await active_boms_by_item(db, component_item_ids)).values():
        by_combo: dict = {}
        for b in item_boms:
            by_combo.setdefault(tuple(_bom_combo_value_ids(b, combo_attr)), []).append(b.id)
        for ids in by_combo.values():
            if len(ids) > 1:
                roles.update({bid: "default" if bid == ids[0] else "alternate" for bid in ids})

    for b in boms:
        b.recipe_role = roles.get(b.id)
        b.attribute_value_ids = bom_attr_map.get(b.id, [])
        b.operation_count = op_counts.get(b.id, 0)
        b.is_root = b.item_id not in component_item_ids
        for bl in b.lines:
            bl.attribute_value_ids = line_attr_map.get(bl.id, [])

    return window.envelope(boms, total)

async def _load_bom_subtree(bom_id: str, db: AsyncSession, visited: set, combo_attr) -> any:
    if bom_id in visited:
        return None
    visited.add(bom_id)
    result = await db.execute(
        select(BOM).options(
            joinedload(BOM.item),
            joinedload(BOM.customer),
            joinedload(BOM.work_center),
            selectinload(BOM.attribute_values),
            selectinload(BOM.lines).joinedload(BOMLine.item),
            selectinload(BOM.lines).selectinload(BOMLine.attribute_values),
            selectinload(BOM.operations),
            selectinload(BOM.sizes).joinedload(BOMSize.size),
        ).filter(BOM.id == bom_id)
    )
    bom = result.unique().scalars().first()
    if not bom:
        return None
    bom.attribute_value_ids = [v.id for v in bom.attribute_values]

    # Each line's child is the BOM an order would build it from: same candidates and
    # same rule as the explosion, or the designer edits a recipe MRP never uses.
    candidates = await active_boms_by_item(db, {bl.item_id for bl in bom.lines})
    for bl in bom.lines:
        bl.attribute_value_ids = [v.id for v in bl.attribute_values]
        matched = pick_sub_bom(
            candidates.get(bl.item_id), _line_combo_value_ids(bl, combo_attr), combo_attr, bl.sub_bom_id)
        bl.sub_bom = await _load_bom_subtree(str(matched.id), db, visited, combo_attr) if matched else None
    return bom

@router.get("/boms/{bom_id}/tree", response_model=BOMTreeResponse)
async def get_bom_tree(bom_id: str, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_any_permission("bom.view", "manufacturing_order.view", "production_run.view", "work_order.view"))):
    bom = await _load_bom_subtree(bom_id, db, set(), await _combo_attr_id(db))
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")
    return bom

@router.post("/boms/{bom_id}/sample-photo")
async def upload_bom_sample_photo(
    bom_id: str,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('bom.edit')),
):
    result = await db.execute(select(BOM).filter(BOM.id == bom_id))
    bom = result.scalars().first()
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")

    upload_dir = Path("static/boms")
    upload_dir.mkdir(parents=True, exist_ok=True)
    ext = upload_ext(file, IMAGE_EXTS, ".jpg")
    file_path = upload_dir / f"{bom_id}_sample{ext}"
    with file_path.open("wb") as buf:
        await run_in_threadpool(shutil.copyfileobj, file.file, buf)

    bom.sample_photo_url = f"/static/boms/{bom_id}_sample{ext}"
    await db.commit()
    await audit_service.log_activity(db, current_user.id, "UPDATE", "BOM", bom_id, details=f"Uploaded sample photo for BOM {bom.code}")
    return {"sample_photo_url": bom.sample_photo_url}

@router.post("/boms/{bom_id}/design-file")
async def upload_bom_design_file(
    bom_id: str,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('bom.edit')),
):
    result = await db.execute(select(BOM).filter(BOM.id == bom_id))
    bom = result.scalars().first()
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")

    upload_dir = Path("static/boms")
    upload_dir.mkdir(parents=True, exist_ok=True)
    ext = upload_ext(file, DOCUMENT_EXTS, ".pdf")
    file_path = upload_dir / f"{bom_id}_design{ext}"
    with file_path.open("wb") as buf:
        await run_in_threadpool(shutil.copyfileobj, file.file, buf)

    bom.design_file_url = f"/static/boms/{bom_id}_design{ext}"
    await db.commit()
    await audit_service.log_activity(db, current_user.id, "UPDATE", "BOM", bom_id, details=f"Uploaded design file for BOM {bom.code}")
    return {"design_file_url": bom.design_file_url}

def _audit_lines(bom: BOM) -> list[dict]:
    """A BOM's recipe as the audit log shows it. Sorted, because every save replaces the
    line rows and their order isn't part of the recipe."""
    return sorted((
        {"item_code": bl.item_code, "item_id": str(bl.item_id), "qty": float(bl.qty), "percentage": float(bl.percentage)}
        | ({"sub_bom_id": str(bl.sub_bom_id)} if bl.sub_bom_id else {})
        for bl in bom.lines
    ), key=lambda l: (l["item_code"] or "", l["percentage"], l["qty"]))


def _bom_eager_options():
    return [
        joinedload(BOM.item),
        joinedload(BOM.customer),
        joinedload(BOM.work_center),
        selectinload(BOM.attribute_values),
        selectinload(BOM.lines).joinedload(BOMLine.item),
        selectinload(BOM.lines).selectinload(BOMLine.attribute_values),
        selectinload(BOM.operations),
        selectinload(BOM.sizes).joinedload(BOMSize.size),
    ]


@router.put("/boms/{bom_id}", response_model=BOMResponse)
async def update_bom(
    bom_id: str,
    payload: BOMUpdate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('bom.edit')),
):
    result = await db.execute(
        select(BOM).options(*_bom_eager_options()).filter(BOM.id == bom_id)
    )
    bom = result.unique().scalars().first()
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")

    # Checked before anything is changed.
    code = bom.code if payload.code is None else payload.code.strip()
    if not code:
        raise HTTPException(status_code=400, detail="BOM Code can't be blank")
    if code != bom.code and (await db.execute(select(BOM.id).where(BOM.code == code))).first():
        raise HTTPException(status_code=400, detail=f"BOM Code '{code}' already exists")
    removed_sizes: list = []
    if payload.sizes is not None:
        kept = {_size_key(s) for s in payload.sizes if _has_measurement(s)}
        removed_sizes = [sz for sz in bom.sizes if _size_key(sz) not in kept]
        await _check_sizes_removable(db, removed_sizes)

    # Update header fields
    scalar_fields = [
        "description", "qty", "tolerance_percentage", "overdelivery_tolerance_percentage",
        "active", "size_mode",
        "customer_id", "work_center_id", "kerapatan_picks", "kerapatan_unit", "sisir_no",
        "pemakaian_obat", "pembuatan_sample_oleh", "berat_bahan_mateng",
        "berat_bahan_mentah_pelesan", "mesin_lebar", "mesin_panjang_tulisan",
        "mesin_panjang_tarikan", "mesin_panjang_tarikan_bandul_1kg",
        "mesin_panjang_tarikan_bandul_9kg", "celup_lebar", "celup_panjang_tulisan",
        "celup_panjang_tarikan", "celup_panjang_tarikan_bandul_1kg",
        "celup_panjang_tarikan_bandul_9kg",
    ]
    was_active = bom.active
    audited = ["code", *scalar_fields]
    before = {**audit_service.fields_of(bom, audited), "lines": _audit_lines(bom)}
    bom.code = code
    # An explicit null clears a nullable column (unset Machine/Customer, a blank
    # spec) — skipping it kept the old value, as item edit did before 006dc310.
    # Fields the client didn't send, and NOT NULL columns, are left alone.
    for field in scalar_fields:
        if field not in payload.model_fields_set:
            continue
        val = getattr(payload, field)
        if val is None and not BOM.__table__.c[field].nullable:
            continue
        setattr(bom, field, val)

    # Replace BOM-header (variant) attribute values. `is not None` so an empty
    # list clears them; the frontend always sends the full current set.
    if payload.attribute_value_ids is not None:
        if payload.attribute_value_ids:
            av_result = await db.execute(
                select(AttributeValue).filter(AttributeValue.id.in_(payload.attribute_value_ids))
            )
            bom.attribute_values = av_result.scalars().all()
        else:
            bom.attribute_values = []

    # Replace operations first so lines can reference them by sequence
    seq_to_op_id: dict[int, any] = {}
    if payload.operations is not None:
        for op in list(bom.operations):
            await db.delete(op)
        await db.flush()
        for oc in payload.operations:
            if oc.work_center_id is None and oc.operation_id is None:
                continue
            new_op = BOMOperation(
                bom_id=bom.id,
                operation_id=oc.operation_id,
                work_center_id=oc.work_center_id,
                sequence=oc.sequence,
                time_minutes=oc.time_minutes,
            )
            db.add(new_op)
            seq_to_op_id[oc.sequence] = new_op
        await db.flush()

    # Replace lines if provided
    if payload.lines is not None:
        _validate_line_percentages(payload.lines)
        if payload.operations is not None:
            _validate_steps_assigned(payload.operations, payload.lines)
        # Bulk-resolve materials + source locations (avoid per-line N+1)
        material_map, location_map = await _resolve_line_refs(db, payload.lines)
        await _check_pinned_boms(db, payload.lines, material_map)
        for bl in list(bom.lines):
            await db.delete(bl)
        await db.flush()
        for lc in payload.lines:
            material = material_map.get(lc.item_code)
            if not material:
                raise HTTPException(status_code=404, detail=f"Material item '{lc.item_code}' not found")
            resolved_op = seq_to_op_id.get(lc.bom_operation_sequence) if lc.bom_operation_sequence is not None else None
            bom_line = BOMLine(bom_id=bom.id, item_id=material.id, qty=lc.qty, percentage=lc.percentage, bom_operation_id=resolved_op.id if resolved_op else None, is_decoupling_point=lc.is_decoupling_point, sub_bom_id=lc.sub_bom_id)
            if lc.source_location_code:
                loc = location_map.get(lc.source_location_code)
                if not loc:
                    raise HTTPException(status_code=404, detail=f"Source location '{lc.source_location_code}' not found")
                bom_line.source_location_id = loc.id
            if lc.attribute_value_ids:
                av_result = await db.execute(
                    select(AttributeValue).filter(AttributeValue.id.in_(lc.attribute_value_ids))
                )
                bom_line.attribute_values = av_result.scalars().all()
            db.add(bom_line)

    # Upsert sizes: update in-place to preserve IDs referenced by MOs/PRs/SOs
    if payload.sizes is not None:
        existing_by_key = {_size_key(sz): sz for sz in bom.sizes}
        for sc in payload.sizes:
            if not _has_measurement(sc):
                continue
            key = _size_key(sc)
            if key in existing_by_key:
                sz = existing_by_key[key]
                sz.target_measurement = sc.target_measurement
                sz.measurement_min = sc.measurement_min
                sz.measurement_max = sc.measurement_max
                sz.label = sc.label
            else:
                db.add(BOMSize(
                    bom_id=bom.id,
                    size_id=sc.size_id,
                    label=sc.label,
                    target_measurement=sc.target_measurement,
                    measurement_min=sc.measurement_min,
                    measurement_max=sc.measurement_max,
                ))

        for sz in removed_sizes:
            await db.delete(sz)

        await db.flush()
        await stock_service.fill_size_snapshot_gaps(db, bom.id)

    await db.commit()

    # Re-fetch with full eager loading. populate_existing: the session keeps its objects
    # after a commit (expire_on_commit=False), so without it `lines` is still the old
    # collection — in the response and in the audit row's "after".
    result = await db.execute(
        select(BOM).options(*_bom_eager_options()).filter(BOM.id == bom.id)
        .execution_options(populate_existing=True)
    )
    updated_bom = result.unique().scalars().first()

    after = {**audit_service.fields_of(updated_bom, audited), "lines": _audit_lines(updated_bom)}

    verb = "Updated" if was_active == updated_bom.active else "Restored" if updated_bom.active else "Archived"
    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="UPDATE",
        entity_type="BOM",
        entity_id=str(updated_bom.id),
        details=f"{verb} BOM {updated_bom.code}",
        changes=audit_service.diff(before, after),
    )

    await _sync_beam_ends(db, updated_bom)

    await manager.broadcast({"type": "BOM_UPDATE", "action": "UPDATE", "bom_id": str(updated_bom.id), "code": updated_bom.code})

    updated_bom.attribute_value_ids = [v.id for v in updated_bom.attribute_values]
    for bl in updated_bom.lines:
        bl.attribute_value_ids = [v.id for v in bl.attribute_values]

    return updated_bom


async def _contains_itself(db: AsyncSession, bom_id: _uuid.UUID, combo_attr) -> bool:
    """Whether exploding this BOM reaches it again — an endless order."""
    seen: set = set()
    level = {bom_id}
    while level:
        seen |= level
        lines = [l for b in (await boms_with_lines(db, level)).values() for l in b.lines]
        candidates = await active_boms_by_item(db, {l.item_id for l in lines})
        picked = {
            sub.id for l in lines
            if (sub := pick_sub_bom(candidates.get(l.item_id), _line_combo_value_ids(l, combo_attr), combo_attr, l.sub_bom_id))
        }
        if bom_id in picked:
            return True
        level = picked - seen
    return False


@router.post("/boms/{bom_id}/set-default")
async def set_default_bom(
    bom_id: _uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission('bom.edit')),
):
    """Make this the recipe orders use for its item (and combo) wherever a parent BOM
    doesn't name its own. Orders already made keep theirs."""
    bom = (await db.execute(
        select(BOM).options(joinedload(BOM.item), selectinload(BOM.attribute_values)).where(BOM.id == bom_id)
    )).scalars().first()
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")
    code, item_code = bom.code, bom.item_code
    if not bom.active:
        raise HTTPException(status_code=400, detail=f"BOM {code} is archived. Restore it before making it the default.")

    combo_attr = await _combo_attr_id(db)
    combo = _bom_combo_value_ids(bom, combo_attr)
    before = next(b.code for b in (await active_boms_by_item(db, [bom.item_id]))[bom.item_id]
                  if _bom_combo_value_ids(b, combo_attr) == combo)
    # Archived ones too, or a restored BOM would come back as a second default.
    for b in (await db.execute(
        select(BOM).options(selectinload(BOM.attribute_values)).where(BOM.item_id == bom.item_id)
    )).scalars():
        if _bom_combo_value_ids(b, combo_attr) == combo:
            b.is_default = b.id == bom.id
    await db.flush()
    if await _contains_itself(db, bom_id, combo_attr):
        await db.rollback()
        raise HTTPException(
            status_code=400,
            detail=f"BOM {code} can't be the default: it uses {item_code} itself, directly or through a component, so orders would never end.",
        )
    await db.commit()

    await audit_service.log_activity(
        db, user_id=current_user.id, action="UPDATE", entity_type="BOM", entity_id=str(bom_id),
        details=f"Made BOM {code} the default for {item_code}",
        changes=audit_service.diff({"default_bom": before}, {"default_bom": code}),
    )
    await _sync_beam_ends(db, bom)
    await manager.broadcast({"type": "BOM_UPDATE", "action": "UPDATE", "bom_id": str(bom_id), "code": code})
    return {"status": "success", "code": code, "previous": before}


async def _collect_bom_tree(db: AsyncSession, root_id: _uuid.UUID):
    """DFS from root_id via BOMLine.item_id → BOM.item_id.
    Returns (all_ids incl. root, sub_ids deepest-first excl. root, children_map: parent_id -> [child_id])."""
    visited = {root_id}
    order: list[_uuid.UUID] = []
    children_map: dict = {}

    async def visit(node_id):
        item_ids_result = await db.execute(
            select(BOMLine.item_id).filter(BOMLine.bom_id == node_id)
        )
        item_ids = [r[0] for r in item_ids_result.all()]
        children_map[node_id] = []
        if not item_ids:
            return
        sub_boms_result = await db.execute(
            select(BOM.id).filter(BOM.item_id.in_(item_ids))
        )
        for (sub_id,) in sub_boms_result.all():
            if sub_id in visited:
                continue
            visited.add(sub_id)
            children_map[node_id].append(sub_id)
            await visit(sub_id)
            order.append(sub_id)

    await visit(root_id)
    return visited, order, children_map


async def _bom_users(db: AsyncSession, bom_ids: list) -> dict:
    """bom_id -> the production runs and manufacturing orders made from it, whatever
    their status: a finished order keeps its recipe too, so the FK holds."""
    users: dict = {}
    for kind, q in (
        ("MO", select(ManufacturingOrder.bom_id, ManufacturingOrder.code, ManufacturingOrder.status)
            .where(ManufacturingOrder.bom_id.in_(bom_ids)).order_by(ManufacturingOrder.created_at.desc())),
        ("PR", select(PRBomEntry.bom_id, ProductionRun.code, ProductionRun.status)
            .join(ProductionRun, ProductionRun.id == PRBomEntry.pr_id)
            .where(PRBomEntry.bom_id.in_(bom_ids)).order_by(ProductionRun.created_at.desc())),
        ("PR", select(ProductionRun.bom_id, ProductionRun.code, ProductionRun.status)
            .where(ProductionRun.bom_id.in_(bom_ids)).order_by(ProductionRun.created_at.desc())),
    ):
        for bom_id, code, status in (await db.execute(q)).all():
            orders = users.setdefault(bom_id, [])
            order = {"kind": kind, "code": code, "status": status}
            if order not in orders:
                orders.append(order)
    return users


async def _find_shared_sub_boms(db: AsyncSession, all_ids: set, sub_ids: list, children_map: dict, in_use: set) -> set:
    """Among sub_ids (candidates for cascade delete), find those still referenced by a BOMLine
    belonging to a BOM outside the delete tree (all_ids), or whose item has a recipe some
    order was made from (in_use) — these must be preserved.
    Preservation propagates down: a preserved BOM still needs its own sub-BOMs."""
    if not sub_ids:
        return set()

    external_lines = await db.execute(
        select(BOMLine.item_id).filter(BOMLine.bom_id.notin_(all_ids)).distinct()
    )
    external_item_ids = {r[0] for r in external_lines.all()}

    cand_rows = await db.execute(select(BOM.id, BOM.item_id).filter(BOM.id.in_(sub_ids)))
    cand_item_map = {bid: iid for bid, iid in cand_rows.all()}

    # By item, not by BOM: an item still being produced keeps all of its recipes.
    kept_item_ids = external_item_ids | {cand_item_map.get(bid) for bid in in_use}
    preserved: set = {bid for bid in sub_ids if cand_item_map.get(bid) in kept_item_ids}

    def propagate(node_id):
        for child in children_map.get(node_id, []):
            if child not in preserved:
                preserved.add(child)
                propagate(child)

    for bid in list(preserved):
        propagate(bid)

    return preserved


async def _delete_plan(db: AsyncSession, bom: BOM):
    """What deleting this BOM would do: (orders blocking it, BOM ids that go with it —
    children before parent, itself last — and sub-BOM ids that stay). The panel shows
    this plan and DELETE carries it out, so the two can't disagree."""
    all_ids, sub_ids, children_map = await _collect_bom_tree(db, bom.id)
    users = await _bom_users(db, [bom.id, *sub_ids])
    # Sub-BOMs still needed by a BOM outside this tree (shared, e.g. greige base), or
    # already used by an order, are preserved
    preserved = await _find_shared_sub_boms(
        db, all_ids, sub_ids, children_map, {bid for bid in sub_ids if bid in users}
    )
    return users.get(bom.id, []), [bid for bid in sub_ids if bid not in preserved] + [bom.id], preserved


@router.get("/boms/{bom_id}/usage", response_model=BOMUsageResponse)
async def get_bom_usage(
    bom_id: _uuid.UUID,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission('bom.delete', 'bom.edit')),
):
    """What stands in the way of deleting a BOM, and what goes with it."""
    bom = await db.get(BOM, bom_id)
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")
    orders, to_delete, preserved = await _delete_plan(db, bom)

    async def codes(*where) -> list[str]:
        return list((await db.execute(select(BOM.code).where(*where).order_by(BOM.code))).scalars())

    return {
        "orders": orders,
        "deleted_sub_boms": await codes(BOM.id.in_(to_delete[:-1])),
        "kept_sub_boms": await codes(BOM.id.in_(preserved)),
        # Recipes that would lose this level: a BOM line names an item (a pinned BOM
        # that goes away falls back to the item's others), so
        # nothing blocks the delete and new orders would just stop making the component.
        "parent_boms": await codes(
            BOM.active.is_(True), BOM.id != bom.id,
            BOM.id.in_(select(BOMLine.bom_id).where(
                BOMLine.item_id == bom.item_id,
                or_(BOMLine.sub_bom_id.is_(None), BOMLine.sub_bom_id == bom.id),
            )),
        ) if bom.active else [],
        "other_active_boms": await codes(
            BOM.active.is_(True), BOM.id != bom.id, BOM.item_id == bom.item_id,
        ),
    }


@router.delete("/boms/{bom_id}")
async def delete_bom(bom_id: str, db: AsyncSession = Depends(get_async_db), current_user: User = Depends(require_permission('bom.delete'))):
    result = await db.execute(select(BOM).filter(BOM.id == bom_id))
    bom = result.scalars().first()
    if not bom:
        raise HTTPException(status_code=404, detail="BOM not found")

    orders, to_delete, preserved = await _delete_plan(db, bom)
    if orders:
        codes = [o["code"] for o in orders]
        more = f" and {len(codes) - 5} more" if len(codes) > 5 else ""
        raise HTTPException(
            status_code=400,
            detail=(
                f"BOM {bom.code} can't be deleted because it is used by {', '.join(codes[:5])}{more}. "
                "Archive it instead: it leaves the pickers and those orders keep it."
            ),
        )

    deleted_sub_count = len(to_delete) - 1
    kept_count = len(preserved)
    details = f"Deleted BOM {bom.code} and {deleted_sub_count} sub-BOM(s)"
    if kept_count:
        details += f", kept {kept_count} shared sub-BOM(s)"
    deleted_code = bom.code

    try:
        for bid in to_delete:
            r = await db.execute(select(BOM).filter(BOM.id == bid))
            b = r.scalars().first()
            if b:
                await db.delete(b)
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(
            status_code=400,
            detail=f"BOM {deleted_code} can't be deleted because another record still uses it or one of its sub-BOMs."
        )

    await audit_service.log_activity(
        db,
        user_id=current_user.id,
        action="DELETE",
        entity_type="BOM",
        entity_id=bom_id,
        details=details
    )

    await manager.broadcast({"type": "BOM_UPDATE", "action": "DELETE", "bom_id": bom_id, "code": deleted_code})

    message = f"BOM and {deleted_sub_count} sub-BOM(s) deleted"
    if kept_count:
        message += f" ({kept_count} sub-BOM(s) kept, still used elsewhere)"
    return {"status": "success", "message": message, "kept_shared": kept_count}


# --- BOM Automator Profiles ---

@router.get("/bom-automator-profiles", response_model=list[BOMAutomatorProfileResponse])
async def list_bom_automator_profiles(
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("bom.view", "manufacturing_order.view", "production_run.view", "work_order.view")),
):
    # Ordered by name so "first profile" is a stable choice — the client falls back to
    # it as the default template when it has no remembered last-used profile.
    result = await db.execute(
        select(BOMAutomatorProfile)
        .where(BOMAutomatorProfile.user_id == current_user.id)
        .order_by(BOMAutomatorProfile.name)
    )
    return result.scalars().all()


@router.post("/bom-automator-profiles", response_model=BOMAutomatorProfileResponse, status_code=201)
async def create_bom_automator_profile(
    payload: BOMAutomatorProfileCreate,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    profile = BOMAutomatorProfile(
        user_id=current_user.id,
        name=payload.name,
        levels=payload.levels,
        inherit_attributes=payload.inherit_attributes,
    )
    db.add(profile)
    await db.commit()
    await db.refresh(profile)
    return profile


@router.delete("/bom-automator-profiles/{profile_id}", status_code=204)
async def delete_bom_automator_profile(
    profile_id: str,
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(get_current_user),
):
    result = await db.execute(
        select(BOMAutomatorProfile).where(
            BOMAutomatorProfile.id == profile_id,
            BOMAutomatorProfile.user_id == current_user.id,
        )
    )
    profile = result.scalar_one_or_none()
    if not profile:
        raise HTTPException(status_code=404, detail="Profile not found")
    await db.delete(profile)
    await db.commit()
