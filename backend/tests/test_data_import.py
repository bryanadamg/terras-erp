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


def test_colours_are_refused_for_now(client, auth_headers, tmp_path):
    tag = uuid.uuid4().hex[:6].upper()
    _seed(tag)
    colours = _sheet(_post(client, auth_headers, "check", _workbook(tmp_path, tag, with_colours=True)).json(), "Colours")
    assert colours["selected"] is False
    assert colours["problems"] == [{"row": None, "key": None, "reason": "Colours import is not available yet"}]


def test_non_xlsx_is_400(client, auth_headers):
    res = _post(client, auth_headers, "check", b"plain text")
    assert res.status_code == 400 and "xlsx" in res.json()["detail"]


def test_needs_the_data_import_permission(user_factory, client, tmp_path):
    _, headers = user_factory(["item.view"], "no-import")
    tag = uuid.uuid4().hex[:6].upper()
    assert _post(client, headers, "check", _workbook(tmp_path, tag)).status_code == 403
