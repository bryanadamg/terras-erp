"""Settings → Data Import: the client checks, then imports, the legacy migration workbook."""
import asyncio
import io
import json
import logging

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import require_permission
from app.db.session import get_async_db
from app.models.auth import User
from app.legacy.workbook import preview_workbook, spec_json, write_workbook
from app.services import data_import_service
from app.services.xlsx_service import XLSX_MEDIA_TYPE

router = APIRouter()
log = logging.getLogger(__name__)

MAX_BYTES = 25 * 1024 * 1024


async def _handle(file: UploadFile, sheets: str | None, db: AsyncSession, user: User, *, commit: bool,
                  stream: bool = False):
    data = await file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="The workbook is larger than 25 MB")
    chosen = [s.strip() for s in sheets.split(",") if s.strip()] if sheets else None
    if stream:
        # Server-sent events, so GZip and the reverse proxy pass each one straight through.
        return StreamingResponse(_stream(data, chosen, db, user, commit=commit), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache"})
    try:
        report = await data_import_service.run_import(db, data, chosen, commit=commit, user_id=user.id)
    except data_import_service.WorkbookUnreadable as e:
        raise HTTPException(status_code=400, detail=str(e))
    report["preview"] = preview_workbook(data)
    return report


@router.get("/data-import/spec")
def import_spec(current_user: User = Depends(require_permission("data_import.run"))):
    """Every sheet's columns, which are required, and what to type in each."""
    return {"sheets": spec_json()}


@router.get("/data-import/template")
def import_template(current_user: User = Depends(require_permission("data_import.run"))):
    """The empty workbook to fill in: a Guide sheet, then every sheet with its headers."""
    buf = io.BytesIO()
    write_workbook({}, buf, guide=True)
    return Response(content=buf.getvalue(), media_type=XLSX_MEDIA_TYPE,
                    headers={"Content-Disposition": 'attachment; filename="terras-data-import-template.xlsx"'})


async def _stream(data: bytes, chosen, db: AsyncSession, user: User, *, commit: bool):
    """Events: {"progress": {done, total, sheet}} while it runs, then one
    {"result": report} or {"error": message}."""
    state: dict = {}
    task = asyncio.create_task(data_import_service.run_import(
        db, data, chosen, commit=commit, user_id=user.id,
        progress=lambda done, total, sheet: state.update(done=done, total=total, sheet=sheet)))
    line = lambda obj: f"data: {json.dumps(obj)}\n\n"
    try:
        sent = None
        while True:
            finished, _ = await asyncio.wait({task}, timeout=0.25)
            if state and (state["done"], state["sheet"]) != sent:
                sent = (state["done"], state["sheet"])
                yield line({"progress": dict(state)})
            if finished:
                break
        try:
            report = task.result()
        except data_import_service.WorkbookUnreadable as e:
            yield line({"error": str(e)})
            return
        except Exception:
            log.exception("data import failed")
            yield line({"error": "The import stopped on an unexpected error; sheets finished before it are kept."
                        if commit else "The check stopped on an unexpected error."})
            return
        report["preview"] = preview_workbook(data)
        yield line({"result": report})
    finally:
        if not task.done():   # the browser went away mid-run
            task.cancel()


@router.post("/data-import/check")
async def check_import(
    file: UploadFile = File(...),
    sheets: str | None = Form(None),
    stream: bool = Query(False),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("data_import.run")),
):
    """Dry run: what each sheet would create, what already exists, and every problem with its row."""
    return await _handle(file, sheets, db, current_user, commit=False, stream=stream)


@router.post("/data-import/run")
async def run_import(
    file: UploadFile = File(...),
    sheets: str | None = Form(None),
    stream: bool = Query(False),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("data_import.run")),
):
    """Import the chosen sheets, suppliers → items → stock, committing sheet by sheet."""
    return await _handle(file, sheets, db, current_user, commit=True, stream=stream)
