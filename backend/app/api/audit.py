from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.models.audit import AuditLog
from app.models.auth import User
from app.schemas import AuditLogResponse
from app.api.auth import get_current_user, user_has_permission, require_permission
from app.core.pagination import PageParams, PageWindow
from typing import Optional

router = APIRouter()

from app.schemas import AuditLogResponse, PaginatedAuditLogResponse # Add Paginated schema

@router.get("/audit-logs", response_model=PaginatedAuditLogResponse)
def get_audit_logs(
    entity_type: Optional[str] = Query(None),
    entity_id: Optional[str] = Query(None),
    window: PageWindow = Depends(PageParams(default_size=100)),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # Entity-scoped lookups (HistoryPane: "show history for this record") stay
    # open to any authenticated user — they're already viewing a record they
    # have access to. Browsing the full unscoped audit trail (the Audit Logs
    # page) needs audit_log.view, the same grant that page's nav entry checks.
    if not (entity_type and entity_id) and not user_has_permission(current_user, 'audit_log.view'):
        raise HTTPException(status_code=403, detail="Missing permission: audit_log.view")

    query = db.query(AuditLog)

    if entity_type:
        query = query.filter(AuditLog.entity_type == entity_type)
    if entity_id:
        query = query.filter(AuditLog.entity_id == entity_id)
        
    total = query.count()
    items = window.apply(query.order_by(AuditLog.timestamp.desc())).all()
    # Who did it, by name: the user list (GET /users) is admin-only, so a
    # non-admin reader could only show a bare id.
    names = dict(db.query(User.id, func.coalesce(User.full_name, User.username))
                 .filter(User.id.in_({i.user_id for i in items if i.user_id})).all()) if items else {}
    rows = [AuditLogResponse.model_validate(i).model_copy(update={"user_name": names.get(i.user_id)}) for i in items]
    return window.envelope(rows, total)


@router.get("/audit-logs/entity-types", response_model=list[str])
def get_audit_entity_types(
    db: Session = Depends(get_db),
    current_user: User = Depends(require_permission("audit_log.view")),
):
    # Feeds the Audit Logs page's entity filter, so it lists what is actually
    # logged instead of a hand-kept subset. Same gate as the unscoped browse.
    rows = db.query(AuditLog.entity_type).distinct().order_by(AuditLog.entity_type).all()
    return [r[0] for r in rows]
