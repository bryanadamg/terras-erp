"""Settings → Data Import: the client checks, then imports, the legacy migration workbook."""
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.auth import require_permission
from app.db.session import get_async_db
from app.models.auth import User
from app.services import data_import_service

router = APIRouter()

MAX_BYTES = 25 * 1024 * 1024


async def _handle(file: UploadFile, sheets: str | None, db: AsyncSession, user: User, *, commit: bool) -> dict:
    data = await file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=400, detail="The workbook is larger than 25 MB")
    chosen = [s.strip() for s in sheets.split(",") if s.strip()] if sheets else None
    try:
        return await data_import_service.run_import(db, data, chosen, commit=commit, user_id=user.id)
    except data_import_service.WorkbookUnreadable as e:
        raise HTTPException(status_code=400, detail=str(e))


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
