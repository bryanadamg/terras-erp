import uuid
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, or_
from sqlalchemy.orm import joinedload, selectinload
from app.models.item import Item
from app.models.variant import Variant
from app.schemas import VariantCreate
from app.models.attribute import Attribute
from app.models.category import Category
from app.models.uom import UOMFactor


def _source_opts():
    # category chain eager-loaded 2 parent levels deep so Category.path_names
    # (touches self.parent.parent) never triggers a lazy load in async routes
    return [
        joinedload(Item.source_sample),
        joinedload(Item.source_color),
        joinedload(Item.category).joinedload(Category.parent).joinedload(Category.parent),
    ]


async def get_descendant_category_ids(db: AsyncSession, category_id: uuid.UUID) -> list[uuid.UUID]:
    # Plain id columns, not Category.children: sessions run expire_on_commit=False, so
    # a Category already in the identity map keeps a stale children collection that
    # selectinload won't refresh — a subcategory added earlier in the session vanished.
    children = select(Category.id).where(Category.parent_id == category_id)
    result = await db.execute(
        select(Category.id).where(or_(
            Category.id == category_id,
            Category.parent_id == category_id,
            Category.parent_id.in_(children),
        ))
    )
    return list(result.scalars()) or [category_id]


async def category_scope_ids(db: AsyncSession, user) -> set[uuid.UUID] | None:
    """Item categories the user's role may see and act on: each picked category
    (normally a top-level one) plus everything under it. None = unrestricted."""
    allowed = user.role.allowed_categories if user is not None and user.role else None
    if not allowed:
        return None
    ids: set[uuid.UUID] = set()
    for cid in allowed:
        try:
            ids.update(await get_descendant_category_ids(db, uuid.UUID(str(cid))))
        except ValueError:
            continue
    return ids


async def category_scope_allows(db: AsyncSession, user, category_id) -> bool:
    """Whether the role's category scope covers `category_id`. An item without a
    category is never restricted."""
    if not category_id:
        return True
    ids = await category_scope_ids(db, user)
    return ids is None or uuid.UUID(str(category_id)) in ids


async def require_category_scope(db: AsyncSession, user, category_id, prefix: str = ""):
    """403 naming the category and where an admin adds it, when the role's category
    scope doesn't cover `category_id`."""
    if await category_scope_allows(db, user, category_id):
        return
    from fastapi import HTTPException
    name = (await db.execute(select(Category.name).where(Category.id == uuid.UUID(str(category_id))))).scalar()
    role = user.role.name
    raise HTTPException(status_code=403, detail=(
        f"{prefix}Category '{name}' is not in the categories of role '{role}'. "
        f"An admin can add it under Settings → Roles → {role} → Categories."
    ))


def category_scope_clause(column, ids: set[uuid.UUID] | None):
    """SQL filter for a category column under a scope (uncategorised rows pass)."""
    return None if ids is None else or_(column.is_(None), column.in_(ids))


async def create_item(
    db: AsyncSession,
    code: str,
    name: str,
    uom: str,
    category_id: uuid.UUID | None = None,
    source_sample_id: str | None = None,
    source_color_id: str | None = None,
    attribute_ids: list[str] = [],
    variant_type: str | None = None,
    weight_per_unit: float | None = None,
    weight_unit: str | None = None,
    packaging_factor_ids: list[str] = [],
    ends: int | None = None,
    lot_tracked: bool = False,
    is_decoupling_point: bool = False,
    min_stock_level: float | None = None,
    default_source_location_id: uuid.UUID | None = None,
    default_putaway_location_id: uuid.UUID | None = None,
    default_reject_location_id: uuid.UUID | None = None,
) -> Item:
    item = Item(
        code=code,
        name=name,
        uom=uom,
        category_id=category_id,
        source_sample_id=source_sample_id,
        source_color_id=source_color_id,
        variant_type=variant_type,
        weight_per_unit=weight_per_unit,
        weight_unit=weight_unit,
        ends=ends,
        lot_tracked=lot_tracked,
        is_decoupling_point=is_decoupling_point,
        min_stock_level=min_stock_level,
        default_source_location_id=default_source_location_id,
        default_putaway_location_id=default_putaway_location_id,
        default_reject_location_id=default_reject_location_id,
    )

    if attribute_ids:
        result = await db.execute(select(Attribute).filter(Attribute.id.in_(attribute_ids)))
        attrs = result.scalars().all()
        item.attributes = attrs

    # Combo-type items must carry the Combo system attribute so their BOMs can be
    # tagged with a combo value (combo gates BOM selection). Color-type FGs use
    # color_id instead and need no attribute binding (greige BOM is unattributed).
    # Additive (union with attribute_ids), never a replacement — the BOM designer
    # sends both fields for an inline-created combo sub-assembly, and assigning
    # would drop every other attribute in the same payload.
    if variant_type == "combo":
        combo = (await db.execute(select(Attribute).filter(Attribute.system_role == "combo"))).scalars().first()
        if combo and combo.id not in [a.id for a in item.attributes]:
            item.attributes = list(item.attributes) + [combo]

    if packaging_factor_ids:
        result = await db.execute(select(UOMFactor).filter(UOMFactor.id.in_(packaging_factor_ids)))
        item.packaging_factors = result.scalars().all()

    db.add(item)
    await db.commit()

    result = await db.execute(
        select(Item)
        .options(selectinload(Item.attributes), selectinload(Item.packaging_factors), *_source_opts())
        .filter(Item.id == item.id)
    )
    return result.scalars().first()


async def update_item(
    db: AsyncSession,
    item_id: str,
    data: dict
) -> Item | None:
    result = await db.execute(
        select(Item)
        .options(selectinload(Item.attributes), selectinload(Item.packaging_factors), *_source_opts())
        .filter(Item.id == item_id)
    )
    item = result.scalars().first()
    if not item:
        return None

    attribute_ids = data.pop("attribute_ids", None)
    packaging_factor_ids = data.pop("packaging_factor_ids", None)

    # The API passes only fields the client sent (exclude_unset), so an explicit
    # null means "clear it" — honour it on every nullable column (variant type,
    # default locations, min stock, weight, lineage). NOT NULL columns keep the
    # old skip so a stray null can't 500 the update.
    for key, value in data.items():
        if value is None and not Item.__table__.c[key].nullable:
            continue
        setattr(item, key, value)

    if attribute_ids is not None:
        result = await db.execute(select(Attribute).filter(Attribute.id.in_(attribute_ids)))
        attrs = result.scalars().all()
        item.attributes = attrs

    # Keep combo-type FGs bound to the Combo attribute (see create_item), and
    # unbind it when the type moves off combo — otherwise the SO picker still
    # offers combos for an item now marked Color/None.
    if "variant_type" in data:
        combo = (await db.execute(select(Attribute).filter(Attribute.system_role == "combo"))).scalars().first()
        if combo:
            bound = combo.id in [a.id for a in item.attributes]
            if data["variant_type"] == "combo" and not bound:
                item.attributes = list(item.attributes) + [combo]
            elif data["variant_type"] != "combo" and bound:
                item.attributes = [a for a in item.attributes if a.id != combo.id]

    if packaging_factor_ids is not None:
        result = await db.execute(select(UOMFactor).filter(UOMFactor.id.in_(packaging_factor_ids)))
        item.packaging_factors = result.scalars().all()

    await db.commit()

    result = await db.execute(
        select(Item)
        .options(selectinload(Item.attributes), selectinload(Item.packaging_factors), *_source_opts())
        .filter(Item.id == item.id)
    )
    return result.scalars().first()


async def get_item_by_code(db: AsyncSession, code: str) -> Item | None:
    result = await db.execute(
        select(Item)
        .options(selectinload(Item.attributes), selectinload(Item.packaging_factors), *_source_opts())
        .filter(Item.code == code)
    )
    return result.scalars().first()


async def get_items(
    db: AsyncSession,
    skip: int = 0,
    # None = uncapped (a PageWindow with limit None); SQLAlchemy emits no LIMIT.
    limit: int | None = 100,
    user=None,
    search: str = None,
    category_id: uuid.UUID | None = None,
    category_ids: list[uuid.UUID] | None = None,
) -> tuple[list[Item], int]:
    query = select(Item)

    scope = category_scope_clause(Item.category_id, await category_scope_ids(db, user))
    if scope is not None:
        query = query.filter(scope)

    if search:
        search_filter = f"%{search}%"
        query = query.filter(
            or_(Item.code.ilike(search_filter), Item.name.ilike(search_filter))
        )

    if category_id:
        ids = await get_descendant_category_ids(db, category_id)
        query = query.filter(Item.category_id.in_(ids))
    elif category_ids:
        # Union of several root categories' subtrees (e.g. Raw Material + Chemical +
        # Dye for the purchasing scope) — the roots are siblings, not one subtree.
        ids: list[uuid.UUID] = []
        for cid in category_ids:
            ids.extend(await get_descendant_category_ids(db, cid))
        query = query.filter(Item.category_id.in_(ids))

    count_query = select(func.count()).select_from(query.subquery())
    total_result = await db.execute(count_query)
    total = total_result.scalar()

    query = (
        query.options(selectinload(Item.attributes), selectinload(Item.packaging_factors), *_source_opts())
        .order_by(Item.created_at.desc())
        .offset(skip)
        .limit(limit)
    )
    result = await db.execute(query)
    items = result.unique().scalars().all()
    return items, total
