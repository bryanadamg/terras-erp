from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.models.location import Location
from app.models.auth import User
from app.models.audit import AuditLog
from app.schemas import LocationCreate, LocationResponse, LocationUpdate
from app.core.ws_manager import broadcast_sync
from app.api.auth import get_current_user, require_permission
from app.services.usage_service import as_usage, refuse_if_used, usage_counts

router = APIRouter()


def _infer_child_type(parent: Location) -> str:
    """Return the location_type a new child should receive."""
    if parent.location_type == 'warehouse':
        return 'zone'
    if parent.location_type == 'zone':
        return 'bin'
    raise HTTPException(status_code=400, detail="Bins cannot have children (max 3 levels: warehouse > zone > bin)")


def _assert_parent_ok(db: Session, parent_id, *, moving_id=None) -> str | None:
    """Validate parent assignment; return inferred location_type for the child (None = warehouse)."""
    if parent_id is None:
        return 'warehouse'
    if moving_id and str(parent_id) == str(moving_id):
        raise HTTPException(status_code=400, detail="A location cannot be its own parent")
    parent = db.query(Location).filter(Location.id == parent_id).first()
    if not parent:
        raise HTTPException(status_code=404, detail="Parent location not found")
    child_type = _infer_child_type(parent)
    # Moving an existing location: its whole subtree must still fit in 3 levels
    # (a node with grandchildren can only be a warehouse, one with children can't
    # be a bin). In a 3-level tree this also rules out moving under a descendant.
    if moving_id and _subtree_height(db, moving_id) > _DEPTH_ROOM[child_type]:
        raise HTTPException(status_code=400, detail="This location has sub-locations; moving it there would exceed 3 levels (warehouse > zone > bin)")
    return child_type


_TYPE_BY_DEPTH = ('warehouse', 'zone', 'bin')
_DEPTH_ROOM = {'warehouse': 2, 'zone': 1, 'bin': 0}


def _children(db: Session, loc_id) -> list:
    return db.query(Location).filter(Location.parent_id == loc_id).all()


def _subtree_height(db: Session, loc_id) -> int:
    kids = _children(db, loc_id)
    return 0 if not kids else 1 + max(_subtree_height(db, k.id) for k in kids)


def _retype_subtree(db: Session, loc: Location, loc_type: str) -> None:
    """location_type follows depth — re-derive it for a moved node and everything under it."""
    loc.location_type = loc_type
    nxt = _TYPE_BY_DEPTH[min(_TYPE_BY_DEPTH.index(loc_type) + 1, 2)]
    for kid in _children(db, loc.id):
        _retype_subtree(db, kid, nxt)


def _recode_subtree(db: Session, loc: Location, old: str, new: str) -> None:
    """Sub-location codes are built as `<parent code>-<name>`; carry a parent's new
    code down so a renamed zone's bins don't keep the old prefix."""
    for kid in _children(db, loc.id):
        if kid.code.startswith(old + "-"):
            kid_old = kid.code
            kid.code = new + kid.code[len(old):]
            _recode_subtree(db, kid, kid_old, kid.code)


def _compute_full_path(loc_id, id_to_name: dict, id_to_parent: dict) -> str:
    parts = []
    cur = loc_id
    visited = set()
    while cur and cur not in visited:
        visited.add(cur)
        name = id_to_name.get(cur)
        if name:
            parts.append(name)
        cur = id_to_parent.get(cur)
    return " / ".join(reversed(parts))


@router.post("/locations", response_model=LocationResponse)
def create_location(payload: LocationCreate, db: Session = Depends(get_db), current_user: User = Depends(require_permission('location.create'))):
    if db.query(Location).filter(Location.code == payload.code).first():
        raise HTTPException(status_code=400, detail="Location code already exists")
    loc_type = _assert_parent_ok(db, payload.parent_id)
    loc = Location(
        code=payload.code,
        name=payload.name,
        parent_id=payload.parent_id,
        location_type=loc_type,
        is_quarantine=payload.is_quarantine,
    )
    db.add(loc)
    db.commit()
    db.refresh(loc)
    db.add(AuditLog(user_id=current_user.id, action="CREATE", entity_type="Location", entity_id=str(loc.id), details=f"Created location {loc.code}"))
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "locations"})
    return loc


@router.get("/locations", response_model=list[LocationResponse])
def get_locations(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    # Whole set on purpose: a lookup feed (pickers, .find()), and parent_name /
    # full_path / has_children are computed from these rows, so a window would
    # also blank the paths of rows whose parent fell off it.
    rows = db.query(Location).order_by(Location.code).all()
    id_to_name = {r.id: r.name for r in rows}
    id_to_parent = {r.id: r.parent_id for r in rows}
    parents_with_children = {r.parent_id for r in rows if r.parent_id}
    return [
        LocationResponse(
            id=r.id,
            code=r.code,
            name=r.name,
            parent_id=r.parent_id,
            parent_name=id_to_name.get(r.parent_id),
            has_children=r.id in parents_with_children,
            location_type=r.location_type,
            system_code=r.system_code,
            is_quarantine=r.is_quarantine,
            full_path=_compute_full_path(r.id, id_to_name, id_to_parent),
        )
        for r in rows
    ]


@router.patch("/locations/{location_id}", response_model=LocationResponse)
def update_location(location_id: str, payload: LocationUpdate, db: Session = Depends(get_db), current_user: User = Depends(require_permission('location.edit'))):
    loc = db.query(Location).filter(Location.id == location_id).first()
    if not loc:
        raise HTTPException(status_code=404, detail="Location not found")
    data = payload.model_dump(exclude_unset=True)
    if "name" in data and data["name"] is not None:
        if loc.system_code:
            raise HTTPException(status_code=400, detail="System stores cannot be renamed")
        loc.name = data["name"]
    code = (data.get("code") or "").strip()
    if code and code != loc.code:
        if loc.system_code:
            raise HTTPException(status_code=400, detail="System stores cannot be renamed")
        if db.query(Location).filter(Location.code == code, Location.id != loc.id).first():
            raise HTTPException(status_code=400, detail="Location code already exists")
        old_code, loc.code = loc.code, code
        _recode_subtree(db, loc, old_code, code)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(status_code=400, detail="A sub-location's new code already exists")
    if "parent_id" in data:
        if loc.system_code:
            raise HTTPException(status_code=400, detail="System stores cannot be moved")
        new_type = _assert_parent_ok(db, data["parent_id"], moving_id=loc.id)
        loc.parent_id = data["parent_id"]
        _retype_subtree(db, loc, new_type)
    # Hold-area flag is editable on system stores too — a plant may run its QC
    # hold somewhere other than the seeded Quarantine warehouse.
    if data.get("is_quarantine") is not None:
        loc.is_quarantine = data["is_quarantine"]
    db.add(AuditLog(user_id=current_user.id, action="UPDATE", entity_type="Location", entity_id=str(loc.id), details=f"Updated location {loc.code}"))
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "locations"})
    db.refresh(loc)
    return loc


@router.delete("/locations/{location_id}")
def delete_location(location_id: str, db: Session = Depends(get_db), current_user: User = Depends(require_permission('location.delete'))):
    loc = db.query(Location).filter(Location.id == location_id).first()
    if not loc:
        raise HTTPException(status_code=404, detail="Location not found")
    if loc.system_code:
        raise HTTPException(status_code=400, detail="System stores cannot be deleted")
    if db.query(Location).filter(Location.parent_id == loc.id).first():
        raise HTTPException(status_code=400, detail="Remove sub-locations first")
    refuse_if_used(as_usage(usage_counts(db, "locations.id", [loc.id])),
                   f"Location '{loc.name}'", "Those records would lose their location.")
    db.add(AuditLog(user_id=current_user.id, action="DELETE", entity_type="Location", entity_id=str(loc.id), details=f"Deleted location {loc.code}"))
    db.delete(loc)
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "locations"})
    return {"status": "success", "message": "Location deleted"}
