"""Settings → Data Import: the client checks, then imports, the legacy migration workbook."""
import io

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import require_permission
from app.db.session import get_async_db
from app.models.auth import User
from app.legacy.workbook import preview_workbook, spec_json, write_workbook
from app.services import data_import_service
from app.services.xlsx_service import XLSX_MEDIA_TYPE

router = APIRouter()

MAX_BYTES = 25 * 1024 * 1024


async def _handle(file: UploadFile, sheets: str | None, db: AsyncSession, user: User, *, commit: bool) -> dict:
    data = await file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="The workbook is larger than 25 MB")
    chosen = [s.strip() for s in sheets.split(",") if s.strip()] if sheets else None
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


@router.post("/data-import/check")
async def check_import(
    file: UploadFile = File(...),
    sheets: str | None = Form(None),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("data_import.run")),
):
    """Dry run: what each sheet would create, what already exists, and every problem with its row."""
    return await _handle(file, sheets, db, current_user, commit=False)


@router.post("/data-import/run")
async def run_import(
    file: UploadFile = File(...),
    sheets: str | None = Form(None),
    db: AsyncSession = Depends(get_async_db),
    current_user: User = Depends(require_permission("data_import.run")),
):
    """Import the chosen sheets, suppliers → items → stock, committing sheet by sheet."""
    return await _handle(file, sheets, db, current_user, commit=True)
