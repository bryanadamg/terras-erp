"""A QC reject on a split-off piece of a produced lot counts in Production Output.

Client flow (GRG-20261209-003): log 5 kg, split it 4 + 1, QC-reject the 1 kg
piece. The reject looked up the producing completion by the rejected lot's own id,
and a split child has none — so the scrap never reached the completion's
`qty_rejected`, which is all the machine-output report reads.
"""
import uuid

import pytest


@pytest.mark.parametrize("via", ["split", "split-twice", "direct"])
def test_reject_on_split_child_counts_in_production_output(client, auth_headers, via):
    from app.db.session import engine
    from sqlalchemy.orm import Session
    from app.models.location import Location

    t = uuid.uuid4().hex[:6].upper()
    conn = engine.connect()
    sess = Session(conn)
    try:
        sess.add(Location(code=f"SR-LOC-{t}", name="SR Loc"))
        sess.add(Location(code=f"SR-BS-{t}", name="SR Defect"))
        sess.commit()
    finally:
        sess.close()
        conn.close()

    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    fg = client.post("/api/items", json={"code": f"SR-FG-{t}", "name": "SR FG", "uom": "kg", "lot_tracked": True},
                     headers=auth_headers).json()
    client.post("/api/items", json={"code": f"SR-RM-{t}", "name": "SR RM", "uom": "kg"}, headers=auth_headers)
    client.post("/api/stock", json={"item_code": f"SR-RM-{t}", "location_code": f"SR-LOC-{t}", "qty": 10},
                headers=auth_headers)
    bom = client.post("/api/boms", json={
        "code": f"SR-BOM-{t}", "item_code": fg["code"], "qty": 1,
        "lines": [{"item_code": f"SR-RM-{t}", "qty": 1, "percentage": 100.0}],
    }, headers=auth_headers)
    assert bom.status_code == 200, bom.text
    mo = client.post("/api/manufacturing-orders", json={
        "code": f"SR-MO-{t}", "bom_id": bom.json()["id"], "location_code": f"SR-LOC-{t}",
        "source_location_code": f"SR-LOC-{t}", "qty": 5.0,
    }, headers=auth_headers).json()
    locs = {l["code"]: l["id"] for l in client.get("/api/locations", headers=auth_headers).json()}
    wo = client.post("/api/work-orders", json={
        "manufacturing_order_id": mo["id"], "qty": 5.0,
        "input_location_id": locs[f"SR-LOC-{t}"], "output_location_id": locs[f"SR-LOC-{t}"],
    }, headers=auth_headers).json()
    r = client.post(f"/api/manufacturing-orders/{mo['id']}/completions", json={
        "qty_completed": 5.0, "work_order_id": wo["id"], "beam_number": f"SR-LOT-{t}",
    }, headers=auth_headers)
    assert r.status_code == 200, r.text
    (comp,) = client.get(f"/api/manufacturing-orders/{mo['id']}", headers=auth_headers).json()["completions"]
    lot_id = comp["output_batch_id"]
    assert lot_id, comp

    if via == "split":  # the client's flow: split 4 + 1, reject the 1 kg piece
        child = client.post(f"/api/batches/{lot_id}/split", json={"qty": 1.0}, headers=auth_headers)
        assert child.status_code == 200, child.text
        target, body = child.json()["id"], {}
    elif via == "split-twice":  # 5 -> 4 + 1 (S1), S1 -> 0.5 + 0.5 (S1-S1); reject S1 whole
        s1 = client.post(f"/api/batches/{lot_id}/split", json={"qty": 1.0}, headers=auth_headers).json()
        s11 = client.post(f"/api/batches/{s1['id']}/split", json={"qty": 0.5}, headers=auth_headers)
        assert s11.status_code == 200, s11.text
        target, body = s1["id"], {}
        r = client.post(f"/api/batches/{s11.json()['id']}/reject", json={
            "reason": "stain", "location_id": locs[f"SR-BS-{t}"],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
    else:  # control: reject 1 kg straight off the produced lot
        target, body = lot_id, {"qty": 1.0}
    r = client.post(f"/api/batches/{target}/reject", json={
        "reason": "stain", "location_id": locs[f"SR-BS-{t}"], **body,
    }, headers=auth_headers)
    assert r.status_code == 200, r.text

    # What the machine-output report sums: good = qty_completed of non-rejected
    # logs, scrap = qty_rejected (production_reports.py).
    (comp,) = client.get(f"/api/manufacturing-orders/{mo['id']}", headers=auth_headers).json()["completions"]
    assert (comp["qty_completed"], comp["qty_rejected"]) == (4.0, 1.0), comp
