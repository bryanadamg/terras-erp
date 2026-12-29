"""Deleting a record something still uses: say so, and never blank it out silently."""
import uuid


def test_a_record_in_use_is_refused_with_a_reason_not_a_server_error(client, auth_headers):
    tag = uuid.uuid4().hex[:6]
    loc = client.post("/api/locations", json={"code": f"L-{tag}", "name": f"Rack {tag}"}, headers=auth_headers)
    assert loc.status_code == 200, loc.text
    wc = client.post("/api/work-centers", json={
        "code": f"WC-{tag}", "name": "Loom", "input_location_id": loc.json()["id"]}, headers=auth_headers)
    assert wc.status_code == 200, wc.text

    r = client.delete(f"/api/locations/{loc.json()['id']}", headers=auth_headers)
    assert r.status_code == 400, r.text
    assert f"'Rack {tag}' can't be deleted because it is used by 1 work centers" in r.json()["detail"]


def test_a_colour_code_on_a_sales_order_is_archived_not_blanked(client, auth_headers, async_db_session):
    from app.models.color import Color
    tag = uuid.uuid4().hex[:6]
    client.post("/api/uoms", json={"name": "yd"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"DC-{tag}", "name": "X", "uom": "yd"}, headers=auth_headers).json()
    out = {}

    async def seed():
        c = Color(code=f"C-{tag}", name="Abu")
        async_db_session.add(c)
        await async_db_session.commit()
        out["c"] = str(c.id)
    client.portal.call(seed)
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-{tag}", "customer_name": "Acme", "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 1, "color_id": out["c"], "attribute_value_ids": []}],
    }, headers=auth_headers).json()

    r = client.delete(f"/api/colors/{out['c']}", headers=auth_headers)
    assert r.status_code == 200 and r.json()["action"] == "archive", r.text
    line = client.get(f"/api/sales-orders/{so['id']}", headers=auth_headers).json()["lines"][0]
    assert line["color_id"] == out["c"]


def test_a_location_or_machine_other_records_would_silently_lose_is_refused(client, auth_headers, db_session):
    """These foreign keys go null or cascade, so the database never objected."""
    from app.models.item import Item
    from app.models.weaving import WorkCenterHoliday
    from app.models.work_order import WorkOrder
    import datetime
    tag = uuid.uuid4().hex[:6]
    loc = client.post("/api/locations", json={"code": f"L2-{tag}", "name": f"Bin {tag}"}, headers=auth_headers).json()
    db_session.add(Item(code=f"DL-{tag}", name="X", uom="yd", default_putaway_location_id=uuid.UUID(loc["id"])))
    db_session.commit()
    r = client.delete(f"/api/locations/{loc['id']}", headers=auth_headers)
    assert r.status_code == 400 and "1 items" in r.json()["detail"], r.text

    wc = client.post("/api/work-centers", json={"code": f"WC2-{tag}", "name": "Loom"}, headers=auth_headers).json()
    other = client.post("/api/work-centers", json={"code": f"WC3-{tag}", "name": "Spare"}, headers=auth_headers).json()
    db_session.add(Item(code=f"DM-{tag}", name="X", uom="yd"))
    db_session.flush()
    db_session.add(WorkOrder(name="Weave", sequence=1, work_center_id=uuid.UUID(wc["id"]), manufacturing_order_id=_mo(db_session, tag)))
    # A machine's own calendar is part of it and never blocks.
    db_session.add(WorkCenterHoliday(work_center_id=uuid.UUID(other["id"]), holiday_date=datetime.date(2026, 1, 1)))
    db_session.commit()
    r = client.delete(f"/api/work-centers/{wc['id']}", headers=auth_headers)
    assert r.status_code == 400 and "1 work orders" in r.json()["detail"], r.text
    assert client.delete(f"/api/work-centers/{other['id']}", headers=auth_headers).status_code == 200


def _mo(db, tag):
    from app.models.bom import BOM
    from app.models.item import Item
    from app.models.manufacturing import ManufacturingOrder
    item = db.query(Item).filter(Item.code == f"DM-{tag}").one()
    bom = BOM(code=f"DB-{tag}", item_id=item.id, qty=1)
    db.add(bom)
    db.flush()
    mo = ManufacturingOrder(code=f"DMO-{tag}", bom_id=bom.id, item_id=item.id, qty=1)
    db.add(mo)
    db.flush()
    return mo.id


def test_a_recipe_in_use_is_refused(client, auth_headers, async_db_session):
    from app.models.dyeing_setting import DyeRecipe
    from app.models.lab_dip import LabDipRequest
    tag = uuid.uuid4().hex[:6]
    out = {}

    async def seed():
        recipe = DyeRecipe(code=f"R-{tag}", name="Navy")
        async_db_session.add(recipe)
        await async_db_session.flush()
        async_db_session.add(LabDipRequest(code=f"LD-{tag}", approved_recipe_id=recipe.id))
        await async_db_session.commit()
        out["r"] = str(recipe.id)
    client.portal.call(seed)
    r = client.delete(f"/api/dye-recipes/{out['r']}", headers=auth_headers)
    assert r.status_code == 400 and "1 lab dip requests" in r.json()["detail"], r.text


def test_a_missing_permission_is_named_as_the_roles_page_words_it(user_factory, client):
    headers = user_factory(["lot.view"])
    headers = headers if isinstance(headers, dict) else headers[1]
    r = client.delete(f"/api/batches/{uuid.uuid4()}", headers=headers)
    assert r.status_code == 403, r.text
    assert "'Delete Lots'" in r.json()["detail"] and "Settings → Roles" in r.json()["detail"]


def test_database_refusals_are_worded_not_a_500():
    import asyncio
    import json
    from sqlalchemy.exc import IntegrityError
    from app.main import bad_input_handler

    def worded(msg):
        res = asyncio.run(bad_input_handler(None, IntegrityError("x", {}, Exception(msg))))
        return res.status_code, json.loads(res.body)["detail"]

    code, detail = worded('duplicate key value violates unique constraint "ix"\nDETAIL:  Key (po_number)=(PO-1) already exists.')
    assert code == 409 and detail.startswith("'PO-1' already exists")
    code, detail = worded('insert or update on table "a" violates foreign key constraint "b"')
    assert code == 409 and "no longer exists" in detail
    code, detail = worded("value too long for type character varying(64)")
    assert code == 422 and "64" in detail


def test_a_refused_nested_order_keeps_its_reason(client, auth_headers, monkeypatch):
    from fastapi import HTTPException
    from app.services import mrp_service
    tag = uuid.uuid4().hex[:6]
    client.post("/api/uoms", json={"name": "yd"}, headers=auth_headers)
    top, mat = [client.post("/api/items", json={"code": f"{k}-{tag}", "name": k, "uom": "yd"}, headers=auth_headers).json()
                for k in ("NTOP", "NMAT")]
    bom = client.post("/api/boms", json={
        "code": f"NB-{tag}", "item_code": top["code"], "qty": 1,
        "lines": [{"item_code": mat["code"], "qty": 1, "percentage": 100}]}, headers=auth_headers)
    assert bom.status_code == 200, bom.text

    async def refuse(*a, **k):
        raise HTTPException(status_code=422, detail="Component has no recipe")
    monkeypatch.setattr(mrp_service, "create_mo_recursive", refuse)
    r = client.post("/api/manufacturing-orders", json={
        "code": f"NMO-{tag}", "bom_id": bom.json()["id"], "qty": 1, "create_nested": True}, headers=auth_headers)
    assert (r.status_code, r.json()["detail"]) == (422, "Component has no recipe")


def test_a_lot_still_in_stock_is_refused(client, auth_headers, async_db_session):
    """Its balance is keyed by the lot's id as text, so no foreign key would object."""
    from app.models.location import Location
    tag = uuid.uuid4().hex[:6]
    client.post("/api/uoms", json={"name": "yd"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"LS-{tag}", "name": "X", "uom": "yd"}, headers=auth_headers).json()
    out = {}

    async def seed():
        loc = Location(code=f"L4-{tag}", name="Bin")
        async_db_session.add(loc)
        await async_db_session.commit()
        out["loc"] = str(loc.id)
    client.portal.call(seed)
    lot = client.post("/api/batches", json={"item_id": item["id"], "qty": 5, "location_id": out["loc"]}, headers=auth_headers)
    assert lot.status_code in (200, 201), lot.text
    r = client.delete(f"/api/batches/{lot.json()['id']}", headers=auth_headers)
    assert r.status_code == 400 and "still has 5 in stock" in r.json()["detail"], r.text
