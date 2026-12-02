"""Return on the Stage Materials dialog sends a lot back to the store it was staged
from — even when the step's default source is its own input location, which used
to post -qty/+qty at one place and report "returned" while nothing moved."""
import uuid


def test_return_goes_back_to_the_store_the_lot_was_staged_from(client, auth_headers, async_db_session):
    from app.models.batch import Batch
    from app.models.location import Location
    from app.models.routing import WorkCenter
    from app.models.stock_balance import StockBalance

    tag = str(uuid.uuid4())[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    store = Location(code=f"RM-{tag}", name="Raw store")
    wip = Location(code=f"WIP-{tag}", name="Winding WIP")

    async def _locs():
        async_db_session.add_all([store, wip])
        await async_db_session.flush()
        wc = WorkCenter(code=f"WC-{tag}", name="Winder", center_type="GENERAL", node_type="MACHINE")
        async_db_session.add(wc)
        await async_db_session.flush()
        return str(store.id), str(wip.id), str(wc.id)
    store_id, wip_id, wc_id = client.portal.call(_locs)

    client.post("/api/items", json={"code": f"FG-{tag}", "name": "Cone", "uom": "kg"}, headers=auth_headers)
    rm = client.post("/api/items", json={"code": f"RM-{tag}", "name": "Cheese", "uom": "kg", "lot_tracked": True},
                     headers=auth_headers).json()
    bom = client.post("/api/boms", json={"code": f"BOM-{tag}", "item_code": f"FG-{tag}", "qty": 1,
                                         "lines": [{"item_code": f"RM-{tag}", "qty": 1, "percentage": 100.0}]}, headers=auth_headers)
    assert bom.status_code == 200, bom.text
    bom = bom.json()
    # The step's default source IS its input location — the prod shape.
    mo = client.post("/api/manufacturing-orders", json={
        "code": f"MO-{tag}", "bom_id": bom["id"], "location_code": f"WIP-{tag}",
        "source_location_code": f"WIP-{tag}", "qty": 20,
    }, headers=auth_headers)
    assert mo.status_code == 200, mo.text
    wo = client.post("/api/work-orders", json={
        "manufacturing_order_id": mo.json()["id"], "qty": 20, "work_center_id": wc_id,
        "input_location_id": wip_id, "output_location_id": wip_id,
    }, headers=auth_headers).json()

    async def _lot():
        lot = Batch(batch_number=f"LOT-{tag}", item_id=uuid.UUID(rm["id"]))
        async_db_session.add(lot)
        await async_db_session.flush()
        async_db_session.add(StockBalance(item_id=lot.item_id, location_id=store.id, variant_key="",
                                          batch_key=str(lot.id), qty=20))
        await async_db_session.flush()
        return str(lot.id)
    lot_id = client.portal.call(_lot)

    def bal(loc_id):
        async def _q():
            from sqlalchemy import select, func
            return float((await async_db_session.execute(
                select(func.coalesce(func.sum(StockBalance.qty), 0)).where(
                    StockBalance.batch_key == lot_id, StockBalance.location_id == uuid.UUID(loc_id))
            )).scalar())
        return client.portal.call(_q)

    line = {"item_id": rm["id"], "qty": 20, "batch_id": lot_id}
    r = client.post(f"/api/work-orders/{wo['id']}/stage",
                    json={"lines": [{**line, "source_location_id": store_id}]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert (bal(store_id), bal(wip_id)) == (0, 20)

    r = client.post(f"/api/work-orders/{wo['id']}/unstage", json={"lines": [line]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert (bal(store_id), bal(wip_id)) == (20, 0)

    # Nothing staged from elsewhere any more and the default source is the line
    # itself: refuse instead of a no-op "success".
    client.post(f"/api/work-orders/{wo['id']}/stage",
                json={"lines": [{**line, "source_location_id": store_id}]}, headers=auth_headers)
    r = client.post(f"/api/work-orders/{wo['id']}/unstage",
                    json={"lines": [{**line, "destination_location_id": wip_id}]}, headers=auth_headers)
    assert r.status_code == 422, r.text


def test_staging_a_lot_already_on_the_line_counts_as_staged(client, auth_headers, async_db_session):
    """Prod shape (PR-P-150/48-SIM-00001-001-WO-01): the cheese lot was Stock
    Transferred into the dyeing WO's input location before the WO existed, so
    staging it was a WIP -> WIP move. Both legs were tagged "Staging" at one
    location, netted to 0, and the WO stayed NOT_STAGED behind a 200."""
    from app.models.batch import Batch
    from app.models.location import Location
    from app.models.routing import WorkCenter
    from app.models.stock_balance import StockBalance

    tag = str(uuid.uuid4())[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    wip = Location(code=f"WIP-{tag}", name="Winding WIP")

    async def _setup():
        async_db_session.add(wip)
        await async_db_session.flush()
        wc = WorkCenter(code=f"WC-{tag}", name="CB", center_type="GENERAL", node_type="MACHINE")
        async_db_session.add(wc)
        await async_db_session.flush()
        return str(wip.id), str(wc.id)
    wip_id, wc_id = client.portal.call(_setup)

    client.post("/api/items", json={"code": f"FG-{tag}", "name": "Dyed", "uom": "kg"}, headers=auth_headers)
    rm = client.post("/api/items", json={"code": f"RM-{tag}", "name": "Cheese", "uom": "kg", "lot_tracked": True},
                     headers=auth_headers).json()
    bom = client.post("/api/boms", json={"code": f"BOM-{tag}", "item_code": f"FG-{tag}", "qty": 1,
                                         "lines": [{"item_code": f"RM-{tag}", "qty": 0, "percentage": 100.0}]},
                      headers=auth_headers).json()
    mo = client.post("/api/manufacturing-orders", json={
        "code": f"MO-{tag}", "bom_id": bom["id"], "location_code": f"WIP-{tag}",
        "source_location_code": f"WIP-{tag}", "qty": 20,
    }, headers=auth_headers).json()
    wo = client.post("/api/work-orders", json={
        "manufacturing_order_id": mo["id"], "qty": 20, "work_center_id": wc_id,
        "input_location_id": wip_id, "output_location_id": wip_id,
    }, headers=auth_headers).json()

    async def _lot():
        lot = Batch(batch_number=f"LOT-{tag}", item_id=uuid.UUID(rm["id"]))
        async_db_session.add(lot)
        await async_db_session.flush()
        async_db_session.add(StockBalance(item_id=lot.item_id, location_id=wip.id, variant_key="",
                                          batch_key=str(lot.id), qty=20))
        await async_db_session.flush()
        return str(lot.id)
    lot_id = client.portal.call(_lot)

    line = {"item_id": rm["id"], "qty": 20, "batch_id": lot_id, "source_location_id": wip_id}
    r = client.post(f"/api/work-orders/{wo['id']}/stage", json={"lines": [line]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["staging_status"] == "STAGED"

    req = client.get(f"/api/work-orders/{wo['id']}/required-materials", headers=auth_headers).json()
    assert req[0]["staged"] == 20
    assert [l["batch_id"] for l in req[0]["staged_lots"]] == [lot_id]

    # Nothing moved, so the lot is still 20 kg on the line — and it can't be
    # claimed twice by the same WO.
    r = client.post(f"/api/work-orders/{wo['id']}/stage", json={"lines": [line]}, headers=auth_headers)
    assert r.status_code == 409, r.text


def test_returned_lot_is_not_left_reserved_in_the_store(client, auth_headers, async_db_session):
    """A lot staged in place and returned to a store used to leave a net +qty
    "Staging" row at that store, so it read as reserved to the old WO and any
    other WO staging it from the store got a 409."""
    from app.models.batch import Batch
    from app.models.location import Location
    from app.models.routing import WorkCenter
    from app.models.stock_balance import StockBalance

    tag = str(uuid.uuid4())[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    store, line_a, line_b = (Location(code=f"{p}-{tag}", name=p) for p in ("ST", "LA", "LB"))

    async def _setup():
        async_db_session.add_all([store, line_a, line_b])
        await async_db_session.flush()
        wcs = [WorkCenter(code=f"WC{i}-{tag}", name=f"M{i}", center_type="GENERAL", node_type="MACHINE")
               for i in (1, 2)]
        async_db_session.add_all(wcs)
        await async_db_session.flush()
        return [str(w.id) for w in wcs]
    wc_ids = client.portal.call(_setup)

    client.post("/api/items", json={"code": f"FG-{tag}", "name": "Out", "uom": "kg"}, headers=auth_headers)
    rm = client.post("/api/items", json={"code": f"RM-{tag}", "name": "Yarn", "uom": "kg", "lot_tracked": True},
                     headers=auth_headers).json()
    bom = client.post("/api/boms", json={"code": f"BOM-{tag}", "item_code": f"FG-{tag}", "qty": 1,
                                         "lines": [{"item_code": f"RM-{tag}", "qty": 0, "percentage": 100.0}]},
                      headers=auth_headers).json()
    wos = []
    for i, line in enumerate((line_a, line_b)):
        mo = client.post("/api/manufacturing-orders", json={
            "code": f"MO{i}-{tag}", "bom_id": bom["id"], "qty": 20,
        }, headers=auth_headers).json()
        wos.append(client.post("/api/work-orders", json={
            "manufacturing_order_id": mo["id"], "qty": 20, "work_center_id": wc_ids[i],
            "input_location_id": str(line.id), "output_location_id": str(line.id),
        }, headers=auth_headers).json())

    async def _lot():
        lot = Batch(batch_number=f"LOT-{tag}", item_id=uuid.UUID(rm["id"]))
        async_db_session.add(lot)
        await async_db_session.flush()
        async_db_session.add(StockBalance(item_id=lot.item_id, location_id=line_a.id, variant_key="",
                                          batch_key=str(lot.id), qty=20))
        await async_db_session.flush()
        return str(lot.id)
    lot_id = client.portal.call(_lot)

    base = {"item_id": rm["id"], "qty": 20, "batch_id": lot_id}
    r = client.post(f"/api/work-orders/{wos[0]['id']}/stage",
                    json={"lines": [{**base, "source_location_id": str(line_a.id)}]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    r = client.post(f"/api/work-orders/{wos[0]['id']}/unstage",
                    json={"lines": [{**base, "destination_location_id": str(store.id)}]}, headers=auth_headers)
    assert r.status_code == 200, r.text

    r = client.post(f"/api/work-orders/{wos[1]['id']}/stage",
                    json={"lines": [{**base, "source_location_id": str(store.id)}]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["staging_status"] == "STAGED"


def test_reject_into_the_bin_it_already_sits_in_keeps_the_stock(client, async_db_session):
    """move_unlotted_reject debited the source, then bailed when source == defect
    store, writing real scrap off while the caller still named that bin."""
    from app.models.item import Item
    from app.models.location import Location
    from app.models.stock_balance import StockBalance
    from app.services import reject_service

    tag = str(uuid.uuid4())[:8]

    async def _run():
        item = Item(code=f"RJ-{tag}", name="Reject", uom="kg")
        bin_ = Location(code=f"DEF-{tag}", name="Defect store")
        async_db_session.add_all([item, bin_])
        await async_db_session.flush()
        async_db_session.add(StockBalance(item_id=item.id, location_id=bin_.id, variant_key="", batch_key="", qty=5))
        await async_db_session.flush()
        moved = await reject_service.move_unlotted_reject(
            async_db_session, item_id=item.id, qty=5, from_location_id=bin_.id, to_location_id=bin_.id,
            reference_id="T", reference_type="QC_REJECT",
        )
        from sqlalchemy import select, func
        left = (await async_db_session.execute(
            select(func.sum(StockBalance.qty)).where(StockBalance.item_id == item.id))).scalar()
        return moved, float(left)
    assert client.portal.call(_run) == (True, 5.0)
