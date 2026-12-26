import uuid
from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import Text, cast, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from app.db.session import get_db
from app.db.base import Base
from app.models.attribute import Attribute, AttributeValue
from app.models.item import item_attributes
from app.models.manufacturing import MOPlannedComponent
from app.models.production_run import PRBomEntry
from app.models.reservation import StockReservation
from app.models.auth import User
from app.models.audit import AuditLog
from app.schemas import AttributeCreate, AttributeResponse, AttributeValueCreate, AttributeUpdate, AttributeValueUpdate, AttributeValueResponse, AttributeUsageResponse
from app.core.ws_manager import broadcast_sync
from app.api.auth import get_current_user, require_any_permission, require_permission

router = APIRouter()

# What a user calls the records that carry an attribute value. A table missing here
# still counts, under its own name.
_USAGE_LABELS = {
    "bom_values": "BOMs",
    "bom_line_values": "BOM materials",
    "manufacturing_order_values": "manufacturing orders",
    "mo_planned_components": "planned materials of manufacturing orders",
    "pr_bom_entries": "production run lines",
    "sales_order_line_values": "sales order lines",
    "purchase_order_line_values": "purchase order lines",
    "packing_order_values": "packing orders",
    "sample_attribute_values": "samples",
    "sample_requests": "sample requests",
    "stock_balance_values": "stock balances",
    "stock_ledger_values": "stock movements",
    "stock_reservations": "stock reservations",
    "batches": "lots",
    "dye_recipe_attribute_values": "dye recipes",
    "dye_recipe_wash_baths": "dye recipe wash baths",
    "dye_recipe_finishing": "dye recipe finishing steps",
}


def _value_usage(db: Session, value_ids: list) -> list[dict]:
    """Records carrying any of these values, by kind, most first.

    Asked of every foreign key to attribute_values rather than left to the database:
    several of them (BOMs, stock movements, dye recipes) cascade or go null, so a delete
    would go through and quietly strip the value off that history."""
    if not value_ids:
        return []
    counts: dict[str, int] = {}
    for table in Base.metadata.tables.values():
        cols = [c for c in table.columns for fk in c.foreign_keys if fk.target_fullname == "attribute_values.id"]
        if not cols:
            continue
        owner = table.c.id if "id" in table.c else next(c for c in table.primary_key if c not in cols)
        n = db.execute(select(func.count(func.distinct(owner))).where(or_(*[c.in_(value_ids) for c in cols]))).scalar()
        if n:
            counts[table.name] = n
    # The same ids kept as JSON snapshots, which no foreign key guards.
    pattern = "|".join(str(v) for v in value_ids)
    for model in (MOPlannedComponent, PRBomEntry, StockReservation):
        n = db.execute(select(func.count()).select_from(model).where(
            cast(model.attribute_value_ids, Text).op("~")(pattern))).scalar()
        if n:
            counts[model.__tablename__] = n
    return [
        {"label": _USAGE_LABELS.get(name, name.replace("_", " ")), "count": n}
        for name, n in sorted(counts.items(), key=lambda kv: -kv[1])
    ]


def _refuse_if_used(used: list[dict], what: str, instead: str) -> None:
    if used:
        listed = ", ".join(f"{u['count']} {u['label']}" for u in used[:4])
        more = " and more" if len(used) > 4 else ""
        raise HTTPException(status_code=400, detail=f"{what} can't be deleted because it is used by {listed}{more}. {instead}")

@router.post("/attributes", response_model=AttributeResponse)
def create_attribute(payload: AttributeCreate, db: Session = Depends(get_db), current_user: User = Depends(require_permission('attribute.create'))):
    db_attr = db.query(Attribute).filter(Attribute.name == payload.name).first()
    if db_attr:
        raise HTTPException(status_code=400, detail="Attribute already exists")

    attribute = Attribute(name=payload.name)
    db.add(attribute)
    db.commit()
    db.refresh(attribute)

    for v in payload.values:
        attr_val = AttributeValue(attribute_id=attribute.id, value=v.value, hex=v.hex)
        db.add(attr_val)

    db.add(AuditLog(user_id=current_user.id, action="CREATE", entity_type="Attribute", entity_id=str(attribute.id), details=f"Created attribute {attribute.name}"))
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "attributes"})
    db.refresh(attribute)
    return attribute

@router.get("/attributes", response_model=list[AttributeResponse])
def get_attributes(db: Session = Depends(get_db), current_user: User = Depends(get_current_user)):
    return db.query(Attribute).all()

@router.put("/attributes/{attribute_id}", response_model=AttributeResponse)
def update_attribute(attribute_id: str, payload: AttributeUpdate, db: Session = Depends(get_db), current_user: User = Depends(require_permission('attribute.edit'))):
    attribute = db.query(Attribute).filter(Attribute.id == attribute_id).first()
    if not attribute:
        raise HTTPException(status_code=404, detail="Attribute not found")

    changes = []
    if payload.name is not None and payload.name != attribute.name:
        changes.append(f"Renamed attribute {attribute.name} -> {payload.name}")
        attribute.name = payload.name
    if payload.archived is not None and payload.archived != attribute.archived:
        if attribute.is_system:
            raise HTTPException(status_code=400, detail=f"'{attribute.name}' is a system attribute and cannot be archived.")
        changes.append(f"{'Archived' if payload.archived else 'Restored'} attribute {attribute.name}")
        attribute.archived = payload.archived
    if changes:
        db.add(AuditLog(user_id=current_user.id, action="UPDATE", entity_type="Attribute", entity_id=str(attribute.id), details="; ".join(changes)))
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "attributes"})
    db.refresh(attribute)
    return attribute

@router.get("/attributes/{attribute_id}/usage", response_model=AttributeUsageResponse)
def get_attribute_usage(attribute_id: uuid.UUID, db: Session = Depends(get_db), current_user: User = Depends(require_any_permission('attribute.delete', 'attribute.edit'))):
    attribute = db.get(Attribute, attribute_id)
    if not attribute:
        raise HTTPException(status_code=404, detail="Attribute not found")
    return {
        "used_by": _value_usage(db, [v.id for v in attribute.values]),
        "value_count": len(attribute.values),
        "item_count": db.execute(select(func.count()).select_from(item_attributes)
                                 .where(item_attributes.c.attribute_id == attribute.id)).scalar(),
    }

@router.delete("/attributes/{attribute_id}")
def delete_attribute(attribute_id: str, db: Session = Depends(get_db), current_user: User = Depends(require_permission('attribute.delete'))):
    attribute = db.query(Attribute).filter(Attribute.id == attribute_id).first()
    if not attribute:
        raise HTTPException(status_code=404, detail="Attribute not found")
    if attribute.is_system:
        raise HTTPException(status_code=400, detail=f"'{attribute.name}' is a system attribute and cannot be deleted.")
    _refuse_if_used(_value_usage(db, [v.id for v in attribute.values]), f"'{attribute.name}'",
                    "Archive it instead: it is no longer offered, and those records keep it.")

    try:
        db.add(AuditLog(user_id=current_user.id, action="DELETE", entity_type="Attribute", entity_id=str(attribute.id), details=f"Deleted attribute {attribute.name}"))
        db.delete(attribute)
        db.commit()
        broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "attributes"})
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail=f"Cannot delete '{attribute.name}': it is still assigned to items or used in existing transaction records (stock, orders, BOMs, etc). Remove those references first.",
        )
    return {"status": "success", "message": "Attribute deleted"}

@router.post("/attributes/{attribute_id}/values", response_model=AttributeValueResponse)
def add_attribute_value(attribute_id: str, payload: AttributeValueCreate, db: Session = Depends(get_db), current_user: User = Depends(require_permission('attribute.create'))):
    attribute = db.query(Attribute).filter(Attribute.id == attribute_id).first()
    if not attribute:
        raise HTTPException(status_code=404, detail="Attribute not found")

    attr_val = AttributeValue(attribute_id=attribute.id, value=payload.value, hex=payload.hex)
    db.add(attr_val)
    db.commit()
    db.refresh(attr_val)
    db.add(AuditLog(user_id=current_user.id, action="CREATE", entity_type="AttributeValue", entity_id=str(attr_val.id), details=f"Added value '{attr_val.value}' to attribute {attribute.name}"))
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "attributes"})
    return attr_val

@router.put("/attributes/values/{value_id}", response_model=AttributeValueResponse)
def update_attribute_value(value_id: str, payload: AttributeValueUpdate, db: Session = Depends(get_db), current_user: User = Depends(require_permission('attribute.edit'))):
    val = db.query(AttributeValue).filter(AttributeValue.id == value_id).first()
    if not val:
        raise HTTPException(status_code=404, detail="Attribute Value not found")

    old_value = val.value
    val.value = payload.value
    val.hex = payload.hex
    db.add(AuditLog(user_id=current_user.id, action="UPDATE", entity_type="AttributeValue", entity_id=str(val.id), details=f"Renamed value '{old_value}' -> '{payload.value}'"))
    db.commit()
    broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "attributes"})
    db.refresh(val)
    return val

@router.delete("/attributes/values/{value_id}")
def delete_attribute_value(value_id: str, db: Session = Depends(get_db), current_user: User = Depends(require_permission('attribute.delete'))):
    val = db.query(AttributeValue).filter(AttributeValue.id == value_id).first()
    if not val:
        raise HTTPException(status_code=404, detail="Attribute Value not found")
    _refuse_if_used(_value_usage(db, [val.id]), f"Value '{val.value}'", "Those records would lose it.")

    try:
        db.add(AuditLog(user_id=current_user.id, action="DELETE", entity_type="AttributeValue", entity_id=str(val.id), details=f"Deleted value '{val.value}'"))
        db.delete(val)
        db.commit()
        broadcast_sync({"type": "MASTER_DATA_UPDATE", "domain": "attributes"})
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail=f"Cannot delete value '{val.value}': it is still used by existing items or transaction records (stock, orders, BOMs, etc). Remove those references first.",
        )
    return {"status": "success", "message": "Value deleted"}
