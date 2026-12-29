"""Material put away in a warehouse instead of the bin the machine draws from.

The log refused with a bare "Insufficient stock. Current: 0.0" while the lot stood in
full one level up; the refusal now names the bin that is short and where the lot is.
"""
import uuid


def test_log_refusal_says_where_the_lot_is(client, auth_headers):
    from app.db.session import engine
    from sqlalchemy.orm import Session
    from app.models.location import Location

    t = uuid.uuid4().hex[:6].upper()
    # Committed for real: the async routes don't see the test's own transaction.
    with engine.connect() as conn, Session(conn) as sess:
        locs = [Location(code=f"PL-AREA-{t}", name=f"Area {t}"), Location(code=f"PL-BIN-{t}", name=f"Bin {t}")]
        sess.add_all(locs)
        sess.commit()
        area, line = ({"id": str(l.id), "code": l.code} for l in locs)

    def post(path, body, ok=(200, 201)):
        r = client.post(f"/api/{path}", json=body, headers=auth_headers)
        assert r.status_code in ok, r.text
        return r.json()

    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    post("items", {"code": f"PL-FG-{t}", "name": "FG", "uom": "kg"})
    rm = post("items", {"code": f"PL-RM-{t}", "name": "RM", "uom": "kg", "lot_tracked": True})
    lot = post("batches", {"item_id": rm["id"], "location_id": area["id"], "qty": 50})
    bom = post("boms", {"code": f"PL-BOM-{t}", "item_code": f"PL-FG-{t}", "qty": 1,
                        "lines": [{"item_code": rm["code"], "qty": 1, "percentage": 100.0}]})
    mo = post("manufacturing-orders", {"code": f"PL-MO-{t}", "bom_id": bom["id"], "qty": 5.0,
                                       "location_code": line["code"], "source_location_code": line["code"]})
    wo = post("work-orders", {"manufacturing_order_id": mo["id"], "qty": 5.0,
                              "input_location_id": line["id"], "output_location_id": line["id"]})

    log = {"qty_completed": 2.0, "work_order_id": wo["id"], "actual_items": [{"item_id": rm["id"], "qty_used": 2.0}]}
    url = f"manufacturing-orders/{mo['id']}/completions"

    picked = post(url, {**log, "consumed_batches": [lot["id"]]}, ok=(400,))["detail"]
    assert picked.startswith("Insufficient stock. Current: 0.0, Required: 2.0")
    assert f"{rm['code']} at Bin {t}" in picked and f"Area {t} (50)" in picked

    unpicked = post(url, log, ok=(400,))["detail"]
    assert rm["code"] in unpicked and f"Area {t} (50)" in unpicked and f"draws from Bin {t}" in unpicked
