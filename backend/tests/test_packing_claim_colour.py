"""A packing order can only hold lots in its own colour.

`claim_lots` already refused a lot of another size; a lot of another colour got
through and was locked to the order, yet the pack endpoint refuses to draw it
(`resolve_lot_variant`). The order then held a pile it could never pack out and
so could never close, while no other order could draw that lot either.
"""
import uuid


def _seed_location(code):
    from app.db.session import engine as _engine
    from sqlalchemy.orm import Session as _SASession
    from app.models.location import Location as _Location
    conn = _engine.connect()
    sess = _SASession(conn)
    try:
        if not sess.query(_Location).filter_by(code=code).first():
            sess.add(_Location(code=code, name=code))
        sess.commit()
    finally:
        sess.close()
        conn.close()


def test_order_refuses_to_hold_a_lot_of_another_colour(client, auth_headers):
    suffix = uuid.uuid4().hex[:6].upper()
    _seed_location("CLAIMC-SRC")
    _seed_location("CLAIMC-OUT")
    locs = {l["code"]: l["id"] for l in client.get("/api/locations", headers=auth_headers).json()}
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={
        "code": f"CLAIMC-{suffix}", "name": "Claim Colour", "uom": "kg", "lot_tracked": True,
    }, headers=auth_headers).json()
    biru, orange = [client.post("/api/colors", json={"code": f"{n}-{suffix}", "name": f"{n}-{suffix}"},
                                headers=auth_headers).json() for n in ("BIRU", "ORANGE")]
    lots = {}
    for c in (biru, orange):
        r = client.post("/api/batches", json={
            "item_id": item["id"], "qty": 5, "location_id": locs["CLAIMC-SRC"], "color_id": c["id"],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        lots[c["id"]] = r.json()["id"]

    def _order(lot_ids):
        return client.post("/api/packing", json={
            "item_id": item["id"], "qty_target": 5, "color_id": biru["id"],
            "source_location_id": locs["CLAIMC-SRC"], "output_location_id": locs["CLAIMC-OUT"],
            "locked_batch_ids": lot_ids,
        }, headers=auth_headers)

    wrong = _order([lots[orange["id"]]])
    assert wrong.status_code == 400, wrong.text
    assert "colour" in wrong.json()["detail"].lower()

    right = _order([lots[biru["id"]]])
    assert right.status_code == 200, right.text
    assert right.json()["held_lot_count"] == 1
