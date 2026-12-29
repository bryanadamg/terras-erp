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
    assert r.status_code == 409, r.text
    assert "still used by existing records (work centers)" in r.json()["detail"]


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


def test_a_missing_permission_is_named_as_the_roles_page_words_it(user_factory, client):
    headers = user_factory(["lot.view"])
    headers = headers if isinstance(headers, dict) else headers[1]
    r = client.delete(f"/api/batches/{uuid.uuid4()}", headers=headers)
    assert r.status_code == 403, r.text
    assert "'Delete Lots'" in r.json()["detail"] and "Settings → Roles" in r.json()["detail"]
