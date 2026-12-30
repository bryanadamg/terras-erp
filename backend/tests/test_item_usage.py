"""GET /items/{id}/usage: the open orders and recipes behind an item's expanded row."""
import uuid

from app.models.partner import Partner
from tests.test_stock_lot_spill import _seed_location


def _seed(client, headers):
    t = uuid.uuid4().hex[:6].upper()
    client.post("/api/uoms", json={"name": "kg"}, headers=headers)
    _seed_location("IU-LOC")

    def item(suffix, **extra):
        r = client.post("/api/items", json={"code": f"IU-{suffix}-{t}", "name": f"{suffix} {t}", "uom": "kg", **extra}, headers=headers)
        assert r.status_code == 200, r.text
        return r.json()

    fg, yarn = item("FG", weight_per_unit=500, weight_unit="g/y"), item("YARN")
    r = client.post("/api/boms", json={"code": f"BOM-IU-{t}", "item_code": fg["code"], "qty": 1,
                                       "lines": [{"item_code": yarn["code"], "qty": 1, "percentage": 100.0}]}, headers=headers)
    assert r.status_code == 200, r.text
    return t, fg, yarn, r.json()


def _groups(client, headers, item_id):
    r = client.get(f"/api/items/{item_id}/usage", headers=headers)
    assert r.status_code == 200, r.text
    return r.json(), {g["kind"]: g for g in r.json()["orders"]}


def test_usage_lists_the_open_orders_and_recipes_of_an_item(client, auth_headers, async_db_session):
    t, fg, yarn, bom = _seed(client, auth_headers)

    async def _supplier():
        supplier = Partner(name=f"Sup {t}", type="SUPPLIER")
        async_db_session.add(supplier)
        await async_db_session.flush()
        return str(supplier.id)

    supplier_id = client.portal.call(_supplier)
    r = client.post("/api/sales-orders", headers=auth_headers, json={
        "po_number": f"SO-IU-{t}", "customer_name": "Agus",
        "lines": [{"item_id": fg["id"], "qty": 100, "due_date": "2027-02-01T00:00:00"},
                  {"item_id": fg["id"], "qty": 20, "due_date": "2027-01-15T00:00:00"}]})
    assert r.status_code == 200, r.text
    for n, status in (("1", None), ("2", "CANCELLED")):
        r = client.post("/api/manufacturing-orders", headers=auth_headers, json={
            "code": f"MO-IU-{t}-{n}", "bom_id": bom["id"], "location_code": "IU-LOC", "source_location_code": "IU-LOC", "qty": 5})
        assert r.status_code == 200, r.text
        if status:
            r = client.put(f"/api/manufacturing-orders/{r.json()['id']}/status?status={status}", headers=auth_headers)
            assert r.status_code == 200, r.text
    r = client.post("/api/purchase-orders", headers=auth_headers, json={
        "po_number": f"PO-IU-{t}", "supplier_id": supplier_id, "lines": [{"item_id": yarn["id"], "qty": 40}]})
    assert r.status_code == 200, r.text

    body, g = _groups(client, auth_headers, fg["id"])
    (so,) = g["sales"]["orders"]   # two lines, one order: 120 yd at 500 g/y
    assert (so["code"], so["party"], so["qty"], so["uom"], so["due"][:10]) == (f"SO-IU-{t}", "Agus", 60, "kg", "2027-01-15")
    assert [(o["code"], o["qty"], o["done"]) for o in g["making"]["orders"]] == [(f"MO-IU-{t}-1", 5, 0)]
    assert g["using"]["total"] == g["purchase"]["total"] == 0
    assert [b["code"] for b in body["recipes"]] == [f"BOM-IU-{t}"] and body["used_in"] == []

    body, g = _groups(client, auth_headers, yarn["id"])
    assert [(o["code"], o["party"]) for o in g["using"]["orders"]] == [(f"MO-IU-{t}-1", fg["name"])]
    assert [(o["code"], o["party"], o["qty"], o["done"]) for o in g["purchase"]["orders"]] == [(f"PO-IU-{t}", f"Sup {t}", 40, 0)]
    assert body["recipes"] == [] and [b["item_name"] for b in body["used_in"]] == [fg["name"]]

    assert client.get(f"/api/items/{uuid.uuid4()}/usage", headers=auth_headers).status_code == 404


def test_usage_leaves_out_what_the_user_may_not_view(user_factory, client, auth_headers):
    _, buyer = user_factory(["purchase_order.view"], "buyer")
    _, fg, yarn, *_ = _seed(client, auth_headers)
    body, g = _groups(client, buyer, yarn["id"])
    assert list(g) == ["purchase"] and body["recipes"] is None and body["used_in"] is None


def test_stock_grid_narrows_to_one_item(client, auth_headers):
    _, fg, yarn, *_ = _seed(client, auth_headers)
    for i in (fg, yarn):
        r = client.post("/api/stock", json={"item_code": i["code"], "location_code": "IU-LOC", "qty": 7}, headers=auth_headers)
        assert r.status_code == 201, r.text
    body = client.get("/api/stock/balance/paginated", params={"item_id": yarn["id"]}, headers=auth_headers).json()
    assert [r["item_code"] for r in body["items"]] == [yarn["code"]] and body["total"] == 1
