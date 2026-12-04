"""Legacy migration loader: insert-only, dry-run, idempotent."""
import json
import uuid

import pytest
from sqlalchemy import func, select


def _bundle(tmp_path, tag, **overrides):
    """A minimal bundle, every code tagged so tests never collide in the shared test DB."""
    t = tag
    data = {
        "categories": [f"LT{t} > Yarn"],
        "values": {"materials": [], "sizes": [f"Z{t}"], "wash_baths": [f"Cuci {t}"], "finishing_steps": [f"Soft {t}"]},
        "locations": [],
        "partners": [{"name": f"PT LEGACY {t}", "status": "NEW", "legacy_code": "K1", "type": "SUPPLIER",
                      "address": "Jl. 1", "phone": None, "fax": None, "email": None, "contact_person": None}],
        "items": [
            {"code": f"Y{t}", "name": "Yarn", "uom": "kg", "category": f"LT{t} > Yarn", "material": None,
             "lot_tracked": True, "variant_type": None, "sizes": [], "legacy_codes": [f"Y{t}"], "status": "NEW"},
            {"code": f"D{t}", "name": "Dye", "uom": "kg", "category": f"LT{t} > Yarn", "material": None,
             "lot_tracked": False, "variant_type": None, "sizes": [], "legacy_codes": [f"D{t}"], "status": "NEW"},
            {"code": f"F{t}", "name": "Tape", "uom": "yard", "category": f"LT{t} > Yarn", "material": None,
             "lot_tracked": True, "variant_type": "color", "sizes": [f"Z{t}"], "legacy_codes": [f"F{t} Z{t}"], "status": "NEW"},
        ],
        "colors": [{"code": f"C{t}", "name": f"C{t}", "legacy_code": "LD1", "status": "NEW"}],
        "recipes": [{"color_code": f"C{t}", "name": f"C{t}", "notes": "legacy:LD1",
                     "lines": [{"item_code": f"D{t}", "qty_per_liter": 0.22, "chemical_type": "DYE", "sort_order": 0}],
                     "wash_baths": [{"bath_number": 1, "value": f"Cuci {t}"}],
                     "finishing": [{"sort_order": 0, "value": f"Soft {t}"}]}],
        "boms": [{"code": f"LEG-F{t}", "item_code": f"F{t}", "qty": 1, "status": "NEW", "size_mode": "sized",
                  "sizes": [f"Z{t}"], "legacy_parent": f"F{t} Z{t}",
                  "lines": [{"item_code": f"Y{t}", "qty": 2, "percentage": 66.67},
                            {"item_code": f"D{t}", "qty": 1, "percentage": 33.33}]}],
        "opening_stock": [],
    }
    data.update(overrides)
    for name, value in data.items():
        (tmp_path / f"{name}.json").write_text(json.dumps(value))
    return str(tmp_path)


def _count(db, model, **eq):
    q = select(func.count()).select_from(model)
    for k, v in eq.items():
        q = q.filter(getattr(model, k) == v)
    return db.execute(q).scalar()


def test_dry_run_writes_nothing(client, async_db_session, db_session, tmp_path):
    from app.legacy.load import load_masters
    from app.models.item import Item
    tag = uuid.uuid4().hex[:6].upper()
    b = _bundle(tmp_path, tag)

    report = client.portal.call(lambda: load_masters(async_db_session, b, dry_run=True))
    assert report["items"]["created"] == 3 and report["boms"]["created"] == 1
    assert client.portal.call(lambda: _acount(async_db_session, Item, code=f"Y{tag}")) == 0


async def _acount(db, model, **eq):
    q = select(func.count()).select_from(model)
    for k, v in eq.items():
        q = q.filter(getattr(model, k) == v)
    return (await db.execute(q)).scalar()


def test_load_is_idempotent(client, async_db_session, tmp_path):
    from app.legacy.load import load_masters
    tag = uuid.uuid4().hex[:6].upper()
    b = _bundle(tmp_path, tag)
    r1 = client.portal.call(lambda: load_masters(async_db_session, b, dry_run=False))
    assert {k: c["created"] for k, c in r1.items()} == {
        "categories": 2, "values": 3, "locations": 0, "partners": 1, "items": 3, "colors": 1, "recipes": 1, "boms": 1}
    r2 = client.portal.call(lambda: load_masters(async_db_session, b, dry_run=False))
    assert sum(c["created"] for c in r2.values()) == 0
    assert r2["items"]["matched"] == 3 and r2["recipes"]["matched"] == 1 and r2["boms"]["matched"] == 1


def test_existing_item_is_never_modified(client, async_db_session, tmp_path):
    from app.legacy.load import load_masters
    from app.models.item import Item
    tag = uuid.uuid4().hex[:6].upper()

    async def seed():
        async_db_session.add(Item(code=f"Y{tag}", name="Prod name", uom="kg"))
        await async_db_session.flush()
    client.portal.call(seed)

    report = client.portal.call(lambda: load_masters(async_db_session, _bundle(tmp_path, tag), dry_run=False))
    assert report["items"]["matched"] == 1 and report["items"]["differs"] == 1 and report["items"]["created"] == 2

    async def name():
        return (await async_db_session.execute(select(Item.name).filter(Item.code == f"Y{tag}"))).scalar()
    assert client.portal.call(name) == "Prod name"


def test_recipe_wash_baths_link_attribute_values(client, async_db_session, tmp_path):
    from sqlalchemy.orm import selectinload
    from app.legacy.load import load_masters
    from app.models.color import Color
    from app.models.dyeing_setting import DyeRecipe
    tag = uuid.uuid4().hex[:6].upper()
    client.portal.call(lambda: load_masters(async_db_session, _bundle(tmp_path, tag), dry_run=False))

    async def fetch():
        r = (await async_db_session.execute(
            select(DyeRecipe).options(selectinload(DyeRecipe.lines), selectinload(DyeRecipe.wash_baths),
                                      selectinload(DyeRecipe.finishing_steps))
            .join(Color, Color.id == DyeRecipe.color_id).filter(Color.code == f"C{tag}"))).scalars().one()
        c = (await async_db_session.execute(select(Color).filter(Color.code == f"C{tag}"))).scalars().one()
        return r, c
    r, c = client.portal.call(fetch)
    assert r.code == f"DR-C{tag}-00001" and r.notes == "legacy:LD1"
    assert [(float(l.qty_per_liter), l.chemical_type) for l in r.lines] == [(0.22, "DYE")]
    assert [(w.bath_number, w.description) for w in r.wash_baths] == [(1, f"Cuci {tag}")]
    assert all(w.attribute_value_id for w in r.wash_baths) and all(f.attribute_value_id for f in r.finishing_steps)
    assert c.attribute_value_id is not None            # mirrored to the Color Code attribute like the UI does


def test_bom_is_created_inactive_with_its_lines(client, async_db_session, tmp_path):
    from sqlalchemy.orm import selectinload
    from app.legacy.load import load_masters
    from app.models.bom import BOM
    tag = uuid.uuid4().hex[:6].upper()
    client.portal.call(lambda: load_masters(async_db_session, _bundle(tmp_path, tag), dry_run=False))

    async def fetch():
        return (await async_db_session.execute(
            select(BOM).options(selectinload(BOM.lines)).filter(BOM.code == f"LEG-F{tag}"))).scalars().one()
    bom = client.portal.call(fetch)
    assert bom.active is False and bom.size_mode == "sized"
    assert sorted(float(l.percentage) for l in bom.lines) == [33.33, 66.67]


def test_invalid_bom_is_rejected_not_half_written(client, async_db_session, tmp_path):
    from app.legacy.load import load_masters
    from app.models.bom import BOM
    tag = uuid.uuid4().hex[:6].upper()
    bad = [{"code": f"LEG-F{tag}", "item_code": f"F{tag}", "qty": 1, "status": "NEW", "size_mode": "free", "sizes": [],
            "legacy_parent": "x", "lines": [{"item_code": f"Y{tag}", "qty": 1, "percentage": 50.0}]}]
    report = client.portal.call(lambda: load_masters(async_db_session, _bundle(tmp_path, tag, boms=bad), dry_run=False))
    assert report["boms"]["rejected"] == 1 and report["boms"]["created"] == 0
    assert client.portal.call(lambda: _acount(async_db_session, BOM, code=f"LEG-F{tag}")) == 0


# ------------------------------------------------------------ Task 8: opening stock
def _seed_stock_masters(client, db, tag):
    from app.models.item import Item
    from app.models.location import Location

    async def seed():
        db.add_all([Item(code=f"S{tag}", name="Stock item", uom="yard", lot_tracked=True),
                    Location(code=f"L{tag}", name="Legacy bin", location_type="warehouse")])
        await db.flush()
    client.portal.call(seed)


def _stock_bundle(tmp_path, tag, qty=720.0, batch="B" + "1", **row):
    r = {"ref": f"GJ01|PIC-2|{tag} XL|{batch}", "legacy_item": f"{tag} XL", "item_code": f"S{tag}", "size": "XL",
         "color_code": None, "location_code": f"L{tag}", "qty": qty, "uom": "yard", "batch_number": f"{batch}{tag}"}
    r.update(row)
    (tmp_path / "opening_stock.json").write_text(json.dumps([r]))
    return str(tmp_path)


async def _ledger(db, tag):
    from app.models.stock_ledger import StockLedger
    # one test transaction = one now(), so created_at can't order these; sort by value
    return sorted((float(q) for q in (await db.execute(
        select(StockLedger.qty_change).filter(StockLedger.reference_type == "LEGACY_OPENING",
                                               StockLedger.reference_id.like(f"%{tag}%")))).scalars()), reverse=True)


async def _balance(db, tag):
    from app.models.batch import Batch
    from app.models.stock_balance import StockBalance
    b = (await db.execute(select(Batch).filter(Batch.batch_number == f"B1{tag}"))).scalars().one()
    qty = (await db.execute(select(StockBalance.qty).filter(StockBalance.batch_key == str(b.id)))).scalar()
    return b, float(qty)


def test_opening_stock_posts_through_stock_service(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)
    report = client.portal.call(lambda: load_opening_stock(async_db_session, _stock_bundle(tmp_path, tag), dry_run=False))
    assert report["stock"]["posted"] == 1 and report["stock"]["batches_created"] == 1
    assert client.portal.call(lambda: _ledger(async_db_session, tag)) == [720.0]
    batch, qty = client.portal.call(lambda: _balance(async_db_session, tag))
    assert qty == 720.0 and batch.bom_size_snapshot == {"size_name": "XL"} and batch.created_by == "legacy-migration"


def test_opening_stock_dry_run_writes_nothing(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)
    report = client.portal.call(lambda: load_opening_stock(async_db_session, _stock_bundle(tmp_path, tag), dry_run=True))
    assert report["stock"]["posted"] == 1
    assert client.portal.call(lambda: _ledger(async_db_session, tag)) == []


def test_opening_stock_rerun_posts_only_delta(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)
    client.portal.call(lambda: load_opening_stock(async_db_session, _stock_bundle(tmp_path, tag), dry_run=False))
    same = client.portal.call(lambda: load_opening_stock(async_db_session, _stock_bundle(tmp_path, tag), dry_run=False))
    assert same["stock"]["unchanged"] == 1 and same["stock"]["posted"] == 0
    client.portal.call(lambda: load_opening_stock(async_db_session, _stock_bundle(tmp_path, tag, qty=700.0), dry_run=False))
    assert client.portal.call(lambda: _ledger(async_db_session, tag)) == [720.0, -20.0]
    assert client.portal.call(lambda: _balance(async_db_session, tag))[1] == 700.0


def test_opening_stock_never_touches_non_legacy_batches(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    from app.models.batch import Batch
    from app.models.item import Item
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)

    async def seed_prod_lot():
        item_id = (await async_db_session.execute(select(Item.id).filter(Item.code == f"S{tag}"))).scalar()
        async_db_session.add(Batch(batch_number=f"B1{tag}", item_id=item_id, created_by="operator"))
        await async_db_session.flush()
    client.portal.call(seed_prod_lot)
    report = client.portal.call(lambda: load_opening_stock(async_db_session, _stock_bundle(tmp_path, tag), dry_run=False))
    assert report["stock"]["rejected"] == 1 and report["stock"]["posted"] == 0
    assert client.portal.call(lambda: _ledger(async_db_session, tag)) == []


def test_cli_entry_points_import_cleanly():
    """`python -m app.legacy.load` / `.snapshot` start in a fresh interpreter, where model
    import order differs from the running app (a circular import only shows up there)."""
    import subprocess
    import sys
    from pathlib import Path
    backend_dir = Path(__file__).resolve().parents[1]  # /app in the container, backend/ on the CI runner
    for mod in ("app.legacy.load", "app.legacy.snapshot"):
        r = subprocess.run([sys.executable, "-c", f"import {mod}"], capture_output=True, text=True, cwd=backend_dir)
        assert r.returncode == 0, r.stderr[-500:]


def test_each_committed_phase_writes_one_audit_row_in_the_changes_format(client, async_db_session, tmp_path):
    from app.legacy.load import load_masters
    from app.models.audit import AuditLog
    tag = uuid.uuid4().hex[:6].upper()
    client.portal.call(lambda: load_masters(async_db_session, _bundle(tmp_path, tag), dry_run=False))

    async def fetch():
        return (await async_db_session.execute(
            select(AuditLog.changes).filter(AuditLog.action == "LEGACY_IMPORT", AuditLog.entity_type == "items")
            .order_by(AuditLog.timestamp.desc()))).scalars().first()
    changes = client.portal.call(fetch)
    assert changes["created"] == [None, 3]


def test_opening_stock_rerun_with_extra_decimals_is_unchanged(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)
    b = _stock_bundle(tmp_path, tag, qty=3043.4782609)
    client.portal.call(lambda: load_opening_stock(async_db_session, b, dry_run=False))
    again = client.portal.call(lambda: load_opening_stock(async_db_session, b, dry_run=False))
    assert again["stock"]["posted"] == 0 and again["stock"]["unchanged"] == 1


def test_opening_stock_lot_carries_the_size_measurement(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)
    client.portal.call(lambda: load_opening_stock(
        async_db_session, _stock_bundle(tmp_path, tag, size="L", size_measurement=72.0), dry_run=False))
    batch, _ = client.portal.call(lambda: _balance(async_db_session, tag))
    assert batch.bom_size_snapshot == {"size_name": "L", "target_measurement": 72.0}


# ------------------------------------------------- piece-by-piece: phases / categories
def test_only_runs_the_named_phases(client, async_db_session, tmp_path):
    from app.legacy.load import load_masters
    tag = uuid.uuid4().hex[:6].upper()
    report = client.portal.call(lambda: load_masters(async_db_session, _bundle(tmp_path, tag), dry_run=False,
                                                     only=["partners"]))
    assert list(report) == ["partners"] and report["partners"]["created"] == 1
    from app.models.item import Item
    assert client.portal.call(lambda: _acount(async_db_session, Item, code=f"Y{tag}")) == 0


def test_unknown_phase_is_refused():
    import asyncio
    from app.legacy.load import load_masters
    with pytest.raises(ValueError, match="nope"):
        asyncio.run(load_masters(None, "/nonexistent", dry_run=True, only=["nope"]))


def test_categories_limit_items_and_boms_to_that_subtree(client, async_db_session, tmp_path):
    from app.legacy.load import load_masters
    tag = uuid.uuid4().hex[:6].upper()
    b = _bundle(tmp_path, tag)
    items = json.loads((tmp_path / "items.json").read_text())
    items.append({"code": f"OTHER{tag}", "name": "Other", "uom": "kg", "category": f"LT{tag}", "material": None,
                  "lot_tracked": False, "variant_type": None, "sizes": [], "legacy_codes": [f"OTHER{tag}"], "status": "NEW"})
    (tmp_path / "items.json").write_text(json.dumps(items))
    report = client.portal.call(lambda: load_masters(async_db_session, b, dry_run=False,
                                                     only=["categories", "items", "boms"], categories=[f"LT{tag} > Yarn"]))
    assert report["items"]["created"] == 3              # the three under "LT > Yarn", not OTHER
    assert report["boms"]["created"] == 1               # its produced item is under "LT > Yarn"
    from app.models.item import Item
    assert client.portal.call(lambda: _acount(async_db_session, Item, code=f"OTHER{tag}")) == 0


def test_stock_categories_post_only_that_subtree(client, async_db_session, tmp_path):
    from app.legacy.load import load_opening_stock
    tag = uuid.uuid4().hex[:6].upper()
    _seed_stock_masters(client, async_db_session, tag)
    b = _stock_bundle(tmp_path, tag)
    (tmp_path / "items.json").write_text(json.dumps([{"code": f"S{tag}", "category": "Raw Material > NYLON"}]))
    skipped = client.portal.call(lambda: load_opening_stock(async_db_session, b, dry_run=False, categories=["Chemical"]))
    assert skipped["stock"]["posted"] == 0
    posted = client.portal.call(lambda: load_opening_stock(async_db_session, b, dry_run=False, categories=["Raw Material"]))
    assert posted["stock"]["posted"] == 1


# ------------------------------------------------ in-memory bundle / user / rollback
def _partner(tag):
    return {"name": f"PT MEMORY {tag}", "status": "NEW", "legacy_code": "K9", "type": "SUPPLIER",
            "address": None, "phone": None, "fax": None, "email": None, "contact_person": None}


def test_masters_accept_an_in_memory_bundle(client, async_db_session):
    from app.legacy.load import load_masters
    tag = uuid.uuid4().hex[:6].upper()
    report = client.portal.call(lambda: load_masters(async_db_session, {"partners": [_partner(tag)]},
                                                     dry_run=False, only=["partners"]))
    assert report["partners"]["created"] == 1


def test_audit_rows_carry_the_importing_user(client, async_db_session, test_user):
    from app.legacy.load import load_masters
    from app.models.audit import AuditLog
    tag = uuid.uuid4().hex[:6].upper()
    client.portal.call(lambda: load_masters(async_db_session, {"partners": [_partner(tag)]},
                                            dry_run=False, only=["partners"], user_id=test_user.id))

    async def who():
        return (await async_db_session.execute(
            select(AuditLog.user_id).filter(AuditLog.action == "LEGACY_IMPORT", AuditLog.entity_type == "partners")
            .order_by(AuditLog.timestamp.desc()))).scalars().first()
    assert str(client.portal.call(who)) == str(test_user.id)


def test_dry_run_without_rollback_leaves_rows_visible_until_caller_rolls_back(client, async_db_session):
    from app.legacy.load import load_masters
    from app.models.partner import Partner
    tag = uuid.uuid4().hex[:6].upper()
    client.portal.call(lambda: load_masters(async_db_session, {"partners": [_partner(tag)]},
                                            dry_run=True, only=["partners"], rollback=False))
    assert client.portal.call(lambda: _acount(async_db_session, Partner, name=f"PT MEMORY {tag}")) == 1
    client.portal.call(lambda: async_db_session.rollback())
    assert client.portal.call(lambda: _acount(async_db_session, Partner, name=f"PT MEMORY {tag}")) == 0
