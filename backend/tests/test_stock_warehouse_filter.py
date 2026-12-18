"""The Stock On-Hand warehouse filter includes stock booked onto the warehouse itself.

The root was resolved as grandparent-or-parent only, so a row sitting straight
on the warehouse had no root and dropped out — filtering "Finished Goods" showed
its zone/bin stock but hid the lots on Finished Goods itself.
"""
import uuid


def _seed_tree(suffix):
    from app.db.session import engine as _engine
    from sqlalchemy.orm import Session as _SASession
    from app.models.location import Location as _Location
    conn = _engine.connect()
    sess = _SASession(conn)
    try:
        wh = _Location(code=f"WHF-{suffix}", name=f"WHF-{suffix}", location_type="warehouse")
        sess.add(wh); sess.flush()
        zone = _Location(code=f"WHF-{suffix}-Z", name="Z", location_type="zone", parent_id=wh.id)
        sess.add(zone); sess.flush()
        sess.add(_Location(code=f"WHF-{suffix}-Z-B", name="B", location_type="bin", parent_id=zone.id))
        sess.commit()
        return str(wh.id)
    finally:
        sess.close()
        conn.close()


def test_warehouse_filter_includes_stock_on_the_warehouse(client, auth_headers):
    suffix = uuid.uuid4().hex[:6].upper()
    wh_id = _seed_tree(suffix)
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"WHF-{suffix}", "name": "Whf", "uom": "kg"}, headers=auth_headers).json()
    for code in (f"WHF-{suffix}", f"WHF-{suffix}-Z", f"WHF-{suffix}-Z-B"):
        r = client.post("/api/stock", json={"item_code": item["code"], "location_code": code, "qty": 1}, headers=auth_headers)
        assert r.status_code == 201, r.text

    r = client.get("/api/stock/balance/paginated", params={"warehouse_id": wh_id, "search": item["code"]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert len([b for b in r.json()["items"] if b["item_id"] == item["id"]]) == 3
    # Footer kg total follows the filter, not the page or the whole plant.
    assert r.json()["total_kg"] == 3


def test_export_xlsx_is_the_filtered_set(client, auth_headers):
    import io
    from openpyxl import load_workbook
    suffix = uuid.uuid4().hex[:6].upper()
    wh_id = _seed_tree(suffix)
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"WHX-{suffix}", "name": "Whx", "uom": "kg"}, headers=auth_headers).json()
    for code, qty in ((f"WHF-{suffix}", 1.5), (f"WHF-{suffix}-Z-B", 2)):
        client.post("/api/stock", json={"item_code": item["code"], "location_code": code, "qty": qty}, headers=auth_headers)

    r = client.get("/api/stock/balance/export", params={"warehouse_id": wh_id, "search": item["code"]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    ws = load_workbook(io.BytesIO(r.content)).active
    rows = list(ws.iter_rows(values_only=True))
    assert rows[0][0] == "Item Code"
    q = rows[0].index("Qty")
    assert sorted(row[q] for row in rows[1:3]) == [1.5, 2]
    assert rows[-1][0] == "Total kg" and rows[-1][q] == 3.5


def test_search_narrows_by_size_word_and_footer_totals_per_unit(client, auth_headers):
    """"<item> L" is size L only — not XL, whose MO/WO codes end in "-XL" — and the
    footer totals the hits per unit (client: how many of this item, size L?)."""
    suffix = uuid.uuid4().hex[:6].upper()
    _seed_tree(suffix)
    loc_id = next(l["id"] for l in client.get("/api/locations", headers=auth_headers).json() if l["code"] == f"WHF-{suffix}")
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"SZ-{suffix}", "name": "Sz", "uom": "kg", "lot_tracked": True},
                       headers=auth_headers).json()
    sizes = {s["name"]: s["id"] for s in client.get("/api/sizes", headers=auth_headers).json()}
    for n in ("L", "XL"):
        if n not in sizes:
            sizes[n] = client.post("/api/sizes", json={"name": n}, headers=auth_headers).json()["id"]
    lots = {}
    for n, qty in (("L", 2), ("XL", 5)):
        r = client.post("/api/batches", json={"item_id": item["id"], "size_id": sizes[n], "qty": qty, "location_id": loc_id},
                        headers=auth_headers)
        assert r.status_code in (200, 201), r.text
        lots[n] = r.json()["batch_number"]

    r = client.get("/api/stock/balance/paginated", params={"search": f"{item['code']} l"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert [b["batch_number"] for b in r.json()["items"]] == [lots["L"]]
    assert r.json()["qty_totals"] == [{"uom": "kg", "qty": 2.0, "alt": False}]
