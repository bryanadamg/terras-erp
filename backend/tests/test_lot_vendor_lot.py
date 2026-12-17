"""A lot booked in by hand (stock entry, Lots page) carries the supplier's lot number."""
import uuid


def test_manual_lot_keeps_its_supplier_lot(client, auth_headers):
    suffix = uuid.uuid4().hex[:6].upper()
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"VL-{suffix}", "name": "Vl", "uom": "kg"},
                       headers=auth_headers).json()
    r = client.post("/api/batches", json={"item_id": item["id"], "vendor_lot": "  SUP-778  "}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["vendor_lot"] == "SUP-778"
    r = client.post("/api/batches", json={"item_id": item["id"], "vendor_lot": " "}, headers=auth_headers)
    assert r.json()["vendor_lot"] is None
