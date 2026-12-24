"""Settings → Data Import: check and import the legacy migration workbook."""
import uuid

from sqlalchemy import select


def _seed(tag):
    """A raw-material sub-category and a warehouse, committed so the request sees them."""
    from sqlalchemy.orm import Session
    from app.db.session import engine
    from app.models.category import Category
    from app.models.location import Location
    with Session(engine) as s:
        root = s.query(Category).filter_by(name="Raw Material", parent_id=None).first()
        s.add(Category(name=f"DI{tag}", parent_id=root.id))
        s.add(Location(code=f"DIL{tag}", name=f"DI store {tag}", location_type="warehouse"))
        s.commit()


def _workbook(tmp_path, tag, *, location=None, with_colours=False):
    from app.legacy.workbook import write_workbook
    cat = f"Raw Material > DI{tag}"
    bundle = {
        "partners": [{"name": f"PT DI SUPPLIER {tag}", "type": "SUPPLIER", "address": None, "phone": None, "fax": None,
                      "email": None, "contact_person": None, "legacy_code": "K1"}],
        "items": [{"code": f"DIY{tag}", "name": "Nylon", "uom": "kg", "category": cat, "lot_tracked": True,
                   "variant_type": None, "legacy_codes": [f"DIY{tag}"]}],
        "opening_stock": [
            {"ref": f"GM01||DIY{tag}|L1", "legacy_item": f"DIY{tag}", "item_code": f"DIY{tag}", "size": None,
             "size_measurement": None, "color_code": None, "location_code": f"DIL{tag}", "qty": 5.0, "uom": "kg",
             "batch_number": f"DIL1{tag}"},
            {"ref": f"GM01||DIY{tag}|L2", "legacy_item": f"DIY{tag}", "item_code": f"DIY{tag}", "size": None,
             "size_measurement": None, "color_code": None, "location_code": location or f"DIL{tag}", "qty": 2.0,
             "uom": "kg", "batch_number": f"DIL2{tag}"},
        ],
        "colors": [{"code": f"DIC{tag}", "name": f"DIC{tag}", "legacy_code": "LD"}] if with_colours else [],
    }
    path = tmp_path / "w.xlsx"
    write_workbook(bundle, str(path))
    return path.read_bytes()


def _post(client, headers, endpoint, data, sheets=None):
    form = {"sheets": sheets} if sheets else {}
    return client.post(f"/api/data-import/{endpoint}", headers=headers, data=form,
                       files={"file": ("w.xlsx", data, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})


def _sheet(body, title):
    return next(s for s in body["sheets"] if s["title"] == title)


def _count(client, db, model, **eq):
    """Read through the request's own session: the API writes inside the test's
    transaction, so a separate connection would never see those rows."""
    from sqlalchemy import func

    async def go():
        q = select(func.count()).select_from(model)
        for k, v in eq.items():
            q = q.filter(getattr(model, k) == v)
        return (await db.execute(q)).scalar()
    return client.portal.call(go)


def test_check_writes_nothing(client, async_db_session, auth_headers, tmp_path):
    from app.models.partner import Partner
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    res = _post(client, auth_headers, "check", _workbook(tmp_path, tag))
    assert res.status_code == 200, res.text
    assert _sheet(res.json(), "Suppliers")["counts"]["created"] == 1
    assert _sheet(res.json(), "Items - raw")["counts"]["created"] == 1
    assert _count(client, async_db_session, Partner, name=f"PT DI SUPPLIER {tag}") == 0


def test_check_sees_items_from_the_same_workbook(client, auth_headers, tmp_path):
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    stock = _sheet(_post(client, auth_headers, "check", _workbook(tmp_path, tag)).json(), "Opening stock")
    assert stock["problems"] == [] and stock["counts"]["posted"] == 2


def test_run_imports_in_order_and_audits_the_user(client, async_db_session, auth_headers, test_user, tmp_path):
    from app.models.audit import AuditLog
    from app.models.item import Item
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    body = _post(client, auth_headers, "run", _workbook(tmp_path, tag)).json()
    assert _sheet(body, "Opening stock")["counts"]["posted"] == 2
    assert _count(client, async_db_session, Item, code=f"DIY{tag}") == 1
    assert _count(client, async_db_session, AuditLog, action="LEGACY_IMPORT", entity_type="items", user_id=test_user.id) >= 1


def test_run_is_idempotent(client, auth_headers, tmp_path):
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    data = _workbook(tmp_path, tag)
    _post(client, auth_headers, "run", data)
    again = _post(client, auth_headers, "run", data).json()
    assert _sheet(again, "Suppliers")["counts"]["created"] == 0
    assert _sheet(again, "Items - raw")["counts"]["created"] == 0
    assert _sheet(again, "Opening stock")["counts"]["posted"] == 0


def test_problems_carry_sheet_and_row(client, auth_headers, tmp_path):
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    stock = _sheet(_post(client, auth_headers, "check", _workbook(tmp_path, tag, location="NOWHERE")).json(), "Opening stock")
    assert [(p["row"], "location" in p["reason"]) for p in stock["problems"]] == [(3, True)]


def test_only_the_ticked_sheets_run(client, async_db_session, auth_headers, tmp_path):
    from app.models.item import Item
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    body = _post(client, auth_headers, "run", _workbook(tmp_path, tag), sheets="Suppliers").json()
    assert _sheet(body, "Items - raw")["selected"] is False
    assert _count(client, async_db_session, Item, code=f"DIY{tag}") == 0


def test_colours_import_with_their_variant(client, async_db_session, auth_headers, tmp_path):
    """The Colours sheet links each shade to the `Colors` variant value it is
    produced as; a variant name not there yet is created under Colors."""
    from app.models.attribute import Attribute, AttributeValue
    from app.models.color import Color
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)

    async def seed_variant():
        attr = (await async_db_session.execute(
            select(Attribute).filter(Attribute.system_role == "color"))).scalars().first()
        if attr is None:
            attr = Attribute(name=f"Colors {tag}", system_role="color")
            async_db_session.add(attr)
            await async_db_session.flush()
        av = AttributeValue(attribute_id=attr.id, value=f"Merah {tag}")
        async_db_session.add(av)
        await async_db_session.flush()
        return av.id
    av_id = client.portal.call(seed_variant)

    from app.legacy.workbook import write_workbook
    path = tmp_path / "c.xlsx"
    write_workbook({"colors": [
        {"code": f"DIC{tag}", "name": f"DIC{tag}", "variant": f"merah {tag}", "legacy_code": "LD"},
        {"code": f"DIX{tag}", "name": f"DIX{tag}", "variant": f"Biru {tag}", "legacy_code": None},
    ]}, str(path))
    body = _post(client, auth_headers, "run", path.read_bytes()).json()
    colours = _sheet(body, "Colours")
    assert colours["selected"] is True
    assert colours["counts"]["created"] == 2
    assert colours["counts"]["variants_created"] == 1
    assert colours["problems"] == []

    async def linked(code):
        return (await async_db_session.execute(
            select(AttributeValue.value, AttributeValue.id).join(Color, Color.variant_attribute_value_id == AttributeValue.id)
            .filter(Color.code == code))).one()
    assert client.portal.call(linked, f"DIC{tag}")[1] == av_id
    assert client.portal.call(linked, f"DIX{tag}")[0] == f"Biru {tag}"


def test_non_xlsx_is_400(client, auth_headers):
    res = _post(client, auth_headers, "check", b"plain text")
    assert res.status_code == 400 and "xlsx" in res.json()["detail"]


def test_needs_the_data_import_permission(user_factory, client, tmp_path):
    _, headers = user_factory(["item.view"], "no-import")
    tag = uuid.uuid4().hex[:6].upper()
    assert _post(client, headers, "check", _workbook(tmp_path, tag)).status_code == 403


def test_finished_goods_carry_their_weight_per_unit(client, async_db_session, auth_headers, tmp_path):
    """Weight/unit and its unit (g/y by default) land on the item, like the form."""
    from sqlalchemy.orm import Session
    from app.db.session import engine
    from app.models.category import Category
    from app.models.item import Item
    from app.legacy.workbook import write_workbook
    tag = uuid.uuid4().hex[:6].upper()
    with Session(engine) as s:
        root = s.query(Category).filter_by(name="Finished Goods", parent_id=None).first()
        if root is None:
            root = Category(name="Finished Goods")
            s.add(root)
            s.flush()
        s.add(Category(name=f"DF{tag}", parent_id=root.id))
        s.commit()
    cat = f"Finished Goods > DF{tag}"

    def fg(code, **w):
        return {"code": code, "name": code, "uom": "yard", "category": cat, "lot_tracked": False,
                "variant_type": None, "legacy_codes": [], **w}
    path = tmp_path / "fg.xlsx"
    write_workbook({"items": [
        fg(f"DFA{tag}", weight_per_unit=12.5, weight_unit="G/Y"),
        fg(f"DFB{tag}", weight_per_unit=8),
        fg(f"DFC{tag}", weight_per_unit=3, weight_unit="kg"),
    ]}, str(path))
    sheet = _sheet(_post(client, auth_headers, "run", path.read_bytes()).json(), "Items - finished goods")
    assert sheet["counts"]["created"] == 2
    assert [(p["row"], "Weight unit" in p["reason"]) for p in sheet["problems"]] == [(4, True)]

    async def weights():
        rows = (await async_db_session.execute(
            select(Item.code, Item.weight_per_unit, Item.weight_unit).filter(Item.code.like(f"DF%{tag}")))).all()
        return {c: (w, u) for c, w, u in rows}
    assert client.portal.call(weights) == {f"DFA{tag}": (12.5, "g/y"), f"DFB{tag}": (8.0, "g/y")}


def test_template_reads_back_clean_and_explains_every_column(client, auth_headers):
    import io
    from openpyxl import load_workbook
    from app.legacy.workbook import SHEETS, read_workbook
    res = client.get("/api/data-import/template", headers=auth_headers)
    assert res.status_code == 200
    wb = load_workbook(io.BytesIO(res.content))
    assert wb.sheetnames == ["Guide"] + [s.title for s in SHEETS]
    rows, problems = read_workbook(res.content)
    assert problems == [] and not any(rows.values())
    spec = client.get("/api/data-import/spec", headers=auth_headers).json()["sheets"]
    assert all(c["note"] for s in spec for c in s["columns"])


def test_check_returns_a_preview_of_each_sheet(client, auth_headers, tmp_path):
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    body = _post(client, auth_headers, "check", _workbook(tmp_path, tag)).json()
    stock = next(p for p in body["preview"] if p["title"] == "Opening stock")
    assert stock["header"][0] == "Item code" and stock["total"] == 2
    assert [r["n"] for r in stock["rows"]] == [2, 3] and stock["rows"][0]["cells"][0] == f"DIY{tag}"


def test_streamed_check_reports_progress_then_the_same_result(client, auth_headers, tmp_path):
    import json
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    data = _workbook(tmp_path, tag)
    plain = _post(client, auth_headers, "check", data).json()
    res = client.post("/api/data-import/check?stream=true", headers=auth_headers,
                      files={"file": ("w.xlsx", data, "application/octet-stream")})
    lines = [json.loads(x.removeprefix("data: ")) for x in res.text.split("\n\n") if x]
    assert lines[-1]["result"]["sheets"] == plain["sheets"]
    steps = [x["progress"] for x in lines[:-1]]
    assert steps and steps[-1]["done"] == steps[-1]["total"] == 4   # 1 supplier + 1 item + 2 stock rows


def test_combo_finished_goods_carry_the_combo_attribute(client, async_db_session, auth_headers, tmp_path):
    """Like the item form: a combo item is bound to Combo, so its BOMs can take a combo value."""
    from sqlalchemy.orm import Session, selectinload
    from app.db.session import engine
    from app.models.attribute import Attribute
    from app.models.category import Category
    from app.models.item import Item
    from app.legacy.workbook import write_workbook
    tag = uuid.uuid4().hex[:6].upper()
    with Session(engine) as s:
        root = s.query(Category).filter_by(name="Finished Goods", parent_id=None).first()
        if root is None:
            root = Category(name="Finished Goods")
            s.add(root)
            s.flush()
        s.add(Category(name=f"DK{tag}", parent_id=root.id))
        if not s.query(Attribute).filter_by(system_role="combo").first():
            s.add(Attribute(name=f"Combo {tag}", system_role="combo"))
        s.commit()
    path = tmp_path / "combo.xlsx"
    write_workbook({"items": [{"code": f"DK{tag}", "name": "combo fg", "uom": "yard",
                               "category": f"Finished Goods > DK{tag}", "lot_tracked": False,
                               "variant_type": "combo", "legacy_codes": []}]}, str(path))
    assert _sheet(_post(client, auth_headers, "run", path.read_bytes()).json(), "Items - finished goods")["counts"]["created"] == 1

    async def roles():
        item = (await async_db_session.execute(
            select(Item).options(selectinload(Item.attributes)).filter(Item.code == f"DK{tag}"))).scalars().one()
        return [a.system_role for a in item.attributes]
    assert client.portal.call(roles) == ["combo"]


def test_combos_import_onto_the_combo_attribute(client, async_db_session, auth_headers, tmp_path):
    """Each new combo is mirrored to a Combo attribute value like the library's own form;
    a code already there is left alone and a name already taken is refused."""
    from app.legacy.workbook import write_workbook
    from app.models.attribute import Attribute, AttributeValue
    from app.models.combo import Combo
    tag = uuid.uuid4().hex[:6].upper()

    async def seed_attribute():
        if (await async_db_session.execute(select(Attribute).filter(Attribute.system_role == "combo"))).first() is None:
            async_db_session.add(Attribute(name=f"Combo {tag}", system_role="combo"))
            await async_db_session.flush()
    client.portal.call(seed_attribute)

    path = tmp_path / "combos.xlsx"
    write_workbook({"combos": [
        {"code": f"K1{tag}", "name": f"Hitam Putih {tag}", "description": "strip"},
        {"code": f"K2{tag}", "name": f"HITAM PUTIH {tag}"},
        {"code": f"K3{tag}" + "X" * 64, "name": f"Panjang {tag}"},
        {"code": f"K4{tag}", "name": f"Merah {tag}"},
    ]}, str(path))
    data = path.read_bytes()
    combos = _sheet(_post(client, auth_headers, "run", data).json(), "Combos")
    assert combos["counts"]["created"] == 2
    assert {(p["row"], p["reason"].split()[0]) for p in combos["problems"]} == {(3, "name"), (4, "Code")}

    async def mirrored():
        return (await async_db_session.execute(
            select(Combo.code, Combo.description, AttributeValue.value, Attribute.system_role)
            .join(AttributeValue, AttributeValue.id == Combo.attribute_value_id)
            .join(Attribute, Attribute.id == AttributeValue.attribute_id)
            .filter(Combo.code.like(f"K%{tag}")).order_by(Combo.code))).all()
    assert [tuple(r) for r in client.portal.call(mirrored)] == [
        (f"K1{tag}", "strip", f"Hitam Putih {tag}", "combo"), (f"K4{tag}", None, f"Merah {tag}", "combo")]

    again = _sheet(_post(client, auth_headers, "run", data).json(), "Combos")
    assert (again["counts"]["created"], again["counts"]["matched"]) == (0, 2)
