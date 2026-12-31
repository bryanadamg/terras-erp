"""Work-center dispatch queue endpoint.

One read-only list per work-center type, priority-ordered and stamped with a
material-readiness verdict — the screen a Dyeing/Weaving/Beaming PIC keeps open.
All the logic lives in services/work_queue_service.py; this file is scoping,
paging and RBAC only.
"""
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession
from collections import Counter

from app.core.pagination import PageParams, PageWindow
from app.db.session import get_async_db
from app.models.auth import User
from app.models.routing import WorkCenter
from app.api.auth import require_any_permission, require_wo_scope
from app.schemas import WorkQueueResponse
from app.services import work_queue_service

router = APIRouter()


@router.get("/work-queue", response_model=WorkQueueResponse)
async def get_work_queue(
    center_type: str = Query("", description="DYEING / WEAVING / BEAMING / ... (aliases resolved)"),
    work_center_id: str = Query("", description="Narrow to a single machine"),
    station_id: uuid.UUID | None = Query(None, description="Narrow to one station: a TYPE/GROUP and all under it, unreleased orders placed by their BOM"),
    verdict: str = Query("", description="Filter to one verdict, or READY_ONLY for startable rows"),
    search: str = Query(""),
    sort: str = Query("date", description="date (scheduled order), readiness (verdict first) or have (substrate coverage)"),
    sort_dir: str = Query("asc", description="asc / desc — only read by sort=have; the other two have one honest direction"),
    overdue_only: bool = Query(False),
    undated_only: bool = Query(False, description="Only rows with no planned date (queued by order entry)"),
    include_unreleased: bool = Query(True, description="Include open orders that have no work order yet"),
    unreleased_only: bool = Query(False),
    # Paging is in-memory here: the queue is a computed, priority-ordered list with
    # an allocation walk over the WHOLE set (see work_queue_service), so it cannot be
    # sliced in SQL. Uncapped (size=0) is the Excel export: the whole set is built
    # for every request anyway, so serving it whole only costs the payload.
    window: PageWindow = Depends(PageParams(default_size=50, max_size=200)),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_any_permission("work_order.view", "manufacturing_order.view")),
):
    # A PIC restricted to their own operations (Role.allowed_work_center_types)
    # must not read another floor's queue — the same gate the WO actions use.
    require_wo_scope(current_user, center_type)
    if station_id:
        station = await db.get(WorkCenter, station_id)
        if station is None:
            raise HTTPException(status_code=404, detail="Station not found")
        require_wo_scope(current_user, station.center_type)
        # The station decides the rows, from the whole plant's allocation walk.
        center_type = ""

    rows, materials = await work_queue_service.build_queue(
        db, center_type=center_type, work_center_id=work_center_id, search=search,
        sort=(sort or "date").lower(), sort_dir=(sort_dir or "asc").lower(),
        include_unreleased=include_unreleased, station_id=station_id,
    )
    # Counts are taken before the row filters so the tab badges keep showing the
    # whole queue while the list shows one slice of it.
    counts = dict(Counter(r["verdict"] for r in rows))
    overdue_count = sum(1 for r in rows if r["is_overdue"])
    undated_count = sum(1 for r in rows if r["date_source"] == "created")
    unreleased_count = sum(1 for r in rows if not r["is_released"])

    if unreleased_only:
        rows = [r for r in rows if not r["is_released"]]
    if overdue_only:
        rows = [r for r in rows if r["is_overdue"]]
    if undated_only:
        rows = [r for r in rows if r["date_source"] == "created"]
    if verdict:
        if verdict.upper() == "READY_ONLY":
            keep = {work_queue_service.VERDICT_READY, work_queue_service.VERDICT_STAGED}
            rows = [r for r in rows if r["verdict"] in keep]
        else:
            rows = [r for r in rows if r["verdict"] == verdict.upper()]

    total = len(rows)
    page_rows = (
        rows[window.offset:] if window.uncapped
        else rows[window.offset:window.offset + window.limit]
    )
    return window.envelope(
        page_rows, total, counts=counts,
        overdue_count=overdue_count, undated_count=undated_count,
        unreleased_count=unreleased_count, sort=(sort or "date").lower(),
        sort_dir=(sort_dir or "asc").lower(),
        materials=materials,
    )
