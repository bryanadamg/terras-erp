"""Combo library writes shared by the combos router and Data Import."""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.attribute import Attribute, AttributeValue
from app.models.combo import Combo


async def create_combo(db: AsyncSession, **fields) -> Combo:
    """Insert a Combo and mirror it to a value of the seeded `Combo` variant attribute
    (system_role='combo'), which BOM/SO/sample gating resolves through. Never edit that
    attribute directly. Flushes; the caller commits."""
    combo = Combo(**fields)
    db.add(combo)
    await db.flush()
    attr_id = (await db.execute(
        select(Attribute.id).filter(Attribute.system_role == "combo")
    )).scalars().first()
    if attr_id is not None:
        av = AttributeValue(attribute_id=attr_id, value=fields["name"])
        db.add(av)
        await db.flush()
        combo.attribute_value_id = av.id
    return combo
