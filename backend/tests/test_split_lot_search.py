"""A piece split off a produced lot finds its work order and manufacturing order
through the WO / MO list search, like the lot it came from.

The Lots list shows the piece's WO (it keeps `source_wo_id`), but the searches only
matched the completion log's own output lot — scanning the -S1 label found nothing.
"""
import uuid


def test_split_piece_number_finds_its_wo_and_mo(client, auth_headers):
    from app.db.session import engine
    from sqlalchemy.orm import Session
    from app.models.location import Location

    t = uuid.uuid4().hex[:6].upper()
    conn = engine.connect()
    sess = Session(conn)
    try:
        sess.add(Location(code=f"SS-LOC-{t}", name="SS Loc"))
        sess.commit()
    finally:
        sess.close()
        conn.close()

    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    fg = client.post("/api/items", json={"code": f"SS-FG-{t}", "name": "SS FG", "uom": "kg", "lot_tracked": True},
                     headers=auth_headers).json()
    client.post("/api/items", json={"code": f"SS-RM-{t}", "name": "SS RM", "uom": "kg"}, headers=auth_headers)
    client.post("/api/stock", json={"item_code": f"SS-RM-{t}", "location_code": f"SS-LOC-{t}", "qty": 10},
                headers=auth_headers)
    bom = client.post("/api/boms", json={
        "code": f"SS-BOM-{t}", "item_code": fg["code"], "qty": 1,
        "lines": [{"item_code": f"SS-RM-{t}", "qty": 1, "percentage": 100.0}],
    }, headers=auth_headers).json()
    mo = client.post("/api/manufacturing-orders", json={
        "code": f"SS-MO-{t}", "bom_id": bom["id"], "location_code": f"SS-LOC-{t}",
        "source_location_code": f"SS-LOC-{t}", "qty": 5.0,
    }, headers=auth_headers).json()
    locs = {l["code"]: l["id"] for l in client.get("/api/locations", headers=auth_headers).json()}
    wo = client.post("/api/work-orders", json={
        "manufacturing_order_id": mo["id"], "qty": 5.0,
        "input_location_id": locs[f"SS-LOC-{t}"], "output_location_id": locs[f"SS-LOC-{t}"],
    }, headers=auth_headers).json()
    r = client.post(f"/api/manufacturing-orders/{mo['id']}/completions", json={
        "qty_completed": 5.0, "work_order_id": wo["id"], "beam_number": f"SS-LOT-{t}",
    }, headers=auth_headers)
    assert r.status_code == 200, r.text
    (comp,) = client.get(f"/api/manufacturing-orders/{mo['id']}", headers=auth_headers).json()["completions"]
    piece = client.post(f"/api/batches/{comp['output_batch_id']}/split", json={"qty": 1.0}, headers=auth_headers)
    assert piece.status_code == 200, piece.text
    number = piece.json()["batch_number"]

    wos = client.get("/api/work-orders", params={"search": number}, headers=auth_headers).json()
    assert [w["id"] for w in wos["items"]] == [wo["id"]], number
    mos = client.get("/api/manufacturing-orders", params={"search": number}, headers=auth_headers).json()
    assert mo["id"] in [m["id"] for m in (mos["items"] if isinstance(mos, dict) else mos)], number
