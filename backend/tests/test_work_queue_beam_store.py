"""A weaving order whose warp is beamed but not yet mounted reads READY ("mount it
on the loom"), not SHORT. Prod: MO-4192-20-C-GREIGE-00004-WO-01 sat at SHORT "no
warp mounted" with four freshly warped beams in WIP-GD-BEAM, and the floor read it
as the system losing the beams. Store beams are claimed in date order, whole lots,
so two looms waiting on one beam lot can't both read READY."""
import uuid


def test_warped_beam_in_store_reads_ready_and_is_claimed_once(client, auth_headers, async_db_session):
    from app.models.batch import Batch
    from app.models.item import Item
    from app.models.location import Location
    from app.models.routing import WorkCenter
    from app.models.stock_balance import StockBalance

    tag = str(uuid.uuid4())[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)

    async def _seed():
        store = Location(code=f"BS-{tag}", name="Beam store")
        line1 = Location(code=f"L1-{tag}", name="Loom 1 supply")
        line2 = Location(code=f"L2-{tag}", name="Loom 2 supply")
        async_db_session.add_all([store, line1, line2])
        await async_db_session.flush()
        looms = [WorkCenter(code=f"LM{i}-{tag}", name=f"Loom {i}", center_type="WEAVING",
                            node_type="MACHINE", input_location_id=loc.id, beam_slots=1)
                 for i, loc in ((1, line1), (2, line2))]
        async_db_session.add_all(looms)
        await async_db_session.flush()
        return [str(l.id) for l in looms], [str(line1.id), str(line2.id)], store.id
    loom_ids, line_ids, store_id = client.portal.call(_seed)

    client.post("/api/items", json={"code": f"GRG-{tag}", "name": "Greige", "uom": "kg"}, headers=auth_headers)
    beam = client.post("/api/items", json={"code": f"BEAM-{tag}", "name": "Warp", "uom": "kg"},
                       headers=auth_headers).json()
    bom = client.post("/api/boms", json={"code": f"BOM-{tag}", "item_code": f"GRG-{tag}", "qty": 1,
                                         "lines": [{"item_code": f"BEAM-{tag}", "qty": 0, "percentage": 100.0}]},
                      headers=auth_headers)
    assert bom.status_code == 200, bom.text

    wos = []
    for i in (0, 1):
        mo = client.post("/api/manufacturing-orders", json={
            "code": f"MO{i}-{tag}", "bom_id": bom.json()["id"], "qty": 30,
        }, headers=auth_headers)
        assert mo.status_code == 200, mo.text
        wo = client.post("/api/work-orders", json={
            "manufacturing_order_id": mo.json()["id"], "qty": 30, "work_center_id": loom_ids[i],
            "input_location_id": line_ids[i], "output_location_id": line_ids[i],
            "target_start_date": f"2030-01-0{i + 1}T00:00:00",
        }, headers=auth_headers)
        assert wo.status_code == 200, wo.text
        wos.append(wo.json())

    def queue():
        res = client.get("/api/work-queue", params={"center_type": "WEAVING", "search": tag, "size": 50},
                         headers=auth_headers)
        assert res.status_code == 200, res.text
        return {r["work_order_id"]: r for r in res.json()["items"]}

    # Nothing beamed yet: both short.
    rows = queue()
    assert [rows[w["id"]]["verdict"] for w in wos] == ["SHORT", "SHORT"]

    async def _beam():
        lot = Batch(batch_number=f"BM-{tag}", item_id=uuid.UUID(beam["id"]))
        async_db_session.add(lot)
        await async_db_session.flush()
        async_db_session.add(StockBalance(item_id=lot.item_id, location_id=store_id, variant_key="",
                                          batch_key=str(lot.id), qty=8))
        await async_db_session.flush()
        return str(lot.id)
    lot_id = client.portal.call(_beam)

    # One warped beam in store: the earlier order claims it, the later stays short.
    rows = queue()
    first, second = rows[wos[0]["id"]], rows[wos[1]["id"]]
    assert first["verdict"] == "READY", first["verdict_detail"]
    assert "mount" in first["verdict_detail"]
    m = first["materials"][0]
    assert (m["staged_qty"], m["on_hand_qty"], m["allocated_qty"], m["store_pcs"]) == (0, 8, 8, 1)
    assert second["verdict"] == "SHORT"

    # Mounted on loom 1: that order is staged, and the lot is no longer "in store".
    res = client.post(f"/api/work-centers/{loom_ids[0]}/beam-mounts", json={"batch_id": lot_id, "prep": {
        "prep_type": "TYING_IN", "ends": 100, "operator": "Op",
    }}, headers=auth_headers)
    assert res.status_code == 200, res.text
    rows = queue()
    assert rows[wos[0]["id"]]["verdict"] == "STAGED"
    assert rows[wos[0]["id"]]["materials"][0]["staged_qty"] == 8
    assert rows[wos[1]["id"]]["verdict"] == "SHORT"
