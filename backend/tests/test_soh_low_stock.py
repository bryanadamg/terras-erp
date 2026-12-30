"""Stock On-Hand flags an item whose stock over every location is under its reorder point."""
import io
import uuid

from openpyxl import load_workbook

from tests.test_stock_lot_spill import _seed_location


def test_low_stock_counts_every_location_against_the_items_reorder_point(client, auth_headers):
    t = uuid.uuid4().hex[:6].upper()
    _seed_location("SOHL-A")
    _seed_location("SOHL-B")
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)

    def item(suffix, reorder_point, stock):
        code = f"SOHL-{suffix}-{t}"
        r = client.post("/api/items", json={"code": code, "name": code, "uom": "kg", "min_stock_level": reorder_point},
                        headers=auth_headers)
        assert r.status_code in (200, 201), r.text
        for loc, qty in stock.items():
            r = client.post("/api/stock", json={"item_code": code, "location_code": loc, "qty": qty}, headers=auth_headers)
            assert r.status_code == 201, r.text
        return code

    split = item("SPLIT", 50, {"SOHL-A": 30, "SOHL-B": 30})  # each row under 50, together not
    low = item("LOW", 100, {"SOHL-A": 30, "SOHL-B": 30})
    unset = item("UNSET", None, {"SOHL-A": 9})  # no reorder point: 10

    a = {l["code"]: l["id"] for l in client.get("/api/locations", headers=auth_headers).json()}["SOHL-A"]
    rows = client.get("/api/stock/balance/paginated", params={"search": t, "location_id": a}, headers=auth_headers).json()["items"]
    assert {r["item_code"]: r["low_stock"] for r in rows} == {
        split: None,
        low: {"on_hand": 60, "reorder_point": 100},
        unset: {"on_hand": 9, "reorder_point": 10},
    }

    res = client.get("/api/stock/balance/export", params={"search": t}, headers=auth_headers)
    cells = list(load_workbook(io.BytesIO(res.content)).active.iter_rows(values_only=True))
    header = next(r for r in cells if r and "Low Stock" in r)
    flags = {r[0]: r[header.index("Low Stock")] for r in cells if r and r[0] in (split, low, unset)}
    assert flags == {split: None, low: "LOW", unset: "LOW"}
