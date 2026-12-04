"""A sales order line sold in an alt unit still reads what was packed when the
cartons carry no count of their own.

SO-2026-08-00014/15 (yard lines, no conversion factor): 15 kg and 13 kg packed,
yet `qty_packed_alt` read 0 — the cartons have no `alt_qty`, and the packed pass
only summed counts. The Excel export and the fulfilment bar both showed nothing
packed. Uncounted goods now convert through the line's ordered pair, the same
fallback the dispatched pass already used.
"""
import uuid

from tests.test_packing_lot_lock import _seed_locations, _box


def test_uncounted_cartons_convert_through_the_lines_ordered_pair(client, auth_headers):
    sfx = uuid.uuid4().hex[:6].upper()
    _seed_locations("PAU-SRC", "PAU-OUT")
    locs = {l["code"]: l["id"] for l in client.get("/api/locations", headers=auth_headers).json()}
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={
        "code": f"PAU-{sfx}", "name": "Uncounted FG", "uom": "kg", "lot_tracked": True,
    }, headers=auth_headers).json()
    lot = client.post("/api/batches", json={
        "item_id": item["id"], "qty": 10, "location_id": locs["PAU-SRC"],
    }, headers=auth_headers).json()
    # 20 kg ordered as 40 yard, with no factor — the line's own pair is 2 yd/kg.
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-PAU-{sfx}", "customer_name": "Acme", "order_date": "2026-10-12T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 40, "qty_kg": 20, "qty2": 40, "uom2": "yard",
                   "due_date": "2026-11-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()
    po = client.post("/api/packing", json={
        "item_id": item["id"], "qty_target": 20,
        "sales_order_id": so["id"], "sales_order_line_id": so["lines"][0]["id"],
        "source_location_id": locs["PAU-SRC"], "output_location_id": locs["PAU-OUT"],
    }, headers=auth_headers).json()
    packed = client.post(f"/api/packing/{po['id']}/complete", json={
        "lots": [{"batch_id": lot["id"], "qty": 5}],
        "boxes": [5], "box_packaging_type_ids": [_box(client, auth_headers)],
    }, headers=auth_headers)
    assert packed.status_code == 200, packed.text

    [row] = client.get(f"/api/sales-orders?search=PO-PAU-{sfx}", headers=auth_headers).json()["items"]
    line = row["lines"][0]
    assert line["qty_packed"] == 5
    assert line["qty_packed_alt"] == 10
    assert line["qty_packed_available_alt"] == 10
