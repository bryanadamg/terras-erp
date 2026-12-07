"""Voiding a wrongly entered production log posts the opposite of its stock rows,
keeps the log marked voided, and lets progress and statuses fall back."""
import uuid

from sqlalchemy import select, func

from tests.test_dyeing_output_lot import _setup_dyeing_wo, _log, _lot_on_run


def _completions(client, session, wo_id):
    from app.models.manufacturing import MOCompletion

    async def _read():
        rows = (await session.execute(
            select(MOCompletion).filter(MOCompletion.work_order_id == uuid.UUID(wo_id))
            .order_by(MOCompletion.created_at)
        )).unique().scalars().all()
        for r in rows:
            await session.refresh(r)
        return rows
    return client.portal.call(_read)


def _on_hand(client, session, item_code, batch_id=None):
    from app.models.stock_balance import StockBalance
    from app.models.item import Item

    async def _read():
        q = (select(func.coalesce(func.sum(StockBalance.qty), 0))
             .join(Item, Item.id == StockBalance.item_id).filter(Item.code == item_code))
        if batch_id:
            q = q.filter(StockBalance.batch_key == str(batch_id))
        return float((await session.execute(q)).scalar())
    return client.portal.call(_read)


def _status(client, session, model, id_):
    async def _read():
        row = await session.get(model, uuid.UUID(id_))
        await session.refresh(row)
        return row.status
    return client.portal.call(_read)


def _void(client, headers, mo_id, comp_id, reason="typed 2 instead of 1"):
    return client.post(f"/api/manufacturing-orders/{mo_id}/completions/{comp_id}/void",
                       json={"reason": reason}, headers=headers)


def _codes(client, session, mo_id):
    """(finished, greige) item codes — _setup_dyeing_wo names them after the MO's tag."""
    from app.models.manufacturing import ManufacturingOrder

    async def _read():
        tag = (await session.get(ManufacturingOrder, uuid.UUID(mo_id))).code.removeprefix("MO-DY-")
        return f"DY-FG-{tag}", f"DY-RM-{tag}"
    return client.portal.call(_read)


def test_void_reverses_stock_and_reopens_the_orders(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.work_order import WorkOrder
    from app.models.stock_ledger import StockLedger

    mo_id, wo_id, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, wo_qty=2.0, runs=1)
    fg, rm = _codes(client, async_db_session, mo_id)
    _log(client, auth_headers, mo_id, wo_id, 2.0)
    [comp] = _completions(client, async_db_session, wo_id)
    lot = comp.output_batch_id
    assert _on_hand(client, async_db_session, rm) == 98.0
    assert _on_hand(client, async_db_session, fg, lot) == 2.0
    assert _status(client, async_db_session, WorkOrder, wo_id) == "COMPLETED"
    assert _status(client, async_db_session, ManufacturingOrder, mo_id) == "DELIVERED"
    assert _lot_on_run(client, async_db_session, run_ids[0]) == str(lot)

    res = _void(client, auth_headers, mo_id, comp.id)
    assert res.status_code == 200, res.text

    [comp] = _completions(client, async_db_session, wo_id)
    assert comp.voided_at and comp.void_reason == "typed 2 instead of 1" and comp.rejected
    assert float(comp.qty_rejected or 0) == 0  # never reads as scrap
    assert _on_hand(client, async_db_session, rm) == 100.0
    assert _on_hand(client, async_db_session, fg, lot) == 0.0
    assert _status(client, async_db_session, WorkOrder, wo_id) == "IN_PROGRESS"
    assert _status(client, async_db_session, ManufacturingOrder, mo_id) == "IN_PROGRESS"
    assert _lot_on_run(client, async_db_session, run_ids[0]) is None

    async def _void_rows():
        return (await async_db_session.execute(
            select(func.count()).select_from(StockLedger)
            .filter(StockLedger.completion_id == comp.id, StockLedger.reference_type == "Log Void")
        )).scalar()
    assert client.portal.call(_void_rows) == 2

    # Voided twice is refused; the right figure can be logged again.
    assert _void(client, auth_headers, mo_id, comp.id).status_code == 400
    _log(client, auth_headers, mo_id, wo_id, 1.0)
    assert _on_hand(client, async_db_session, rm) == 99.0


def test_void_guards(user_factory, client, auth_headers, async_db_session):
    from app.services import stock_service
    from app.models.batch import Batch
    from app.models.location import Location

    mo_id, wo_id, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, wo_qty=5.0, runs=0)
    _log(client, auth_headers, mo_id, wo_id, 1.0)
    _log(client, auth_headers, mo_id, wo_id, 1.0)
    first, second = _completions(client, async_db_session, wo_id)

    _, logger = user_factory(["work_order.log", "work_order.edit"], "void-logger")
    assert _void(client, logger, mo_id, second.id).status_code == 403
    assert _void(client, auth_headers, mo_id, second.id, reason="  ").status_code == 400

    # Newest first.
    res = _void(client, auth_headers, mo_id, first.id)
    assert res.status_code == 400 and "newer log" in res.text

    # An output lot that has moved since can't be pulled back.
    async def _move():
        lot = await async_db_session.get(Batch, second.output_batch_id)
        dest = Location(code=f"DEST-{uuid.uuid4().hex[:6]}", name="Elsewhere")
        async_db_session.add(dest)
        await async_db_session.flush()
        kw = dict(item_id=lot.item_id, reference_type="Transfer", reference_id="T-1", batch_id=lot.id)
        await stock_service.add_stock_entry(async_db_session, location_id=second.output_location_id, qty_change=-1.0, **kw)
        await stock_service.add_stock_entry(async_db_session, location_id=dest.id, qty_change=1.0, **kw)
    client.portal.call(_move)
    res = _void(client, auth_headers, mo_id, second.id)
    assert res.status_code == 400 and "moved since" in res.text


def test_a_log_from_before_voiding_existed_is_refused(client, auth_headers, async_db_session):
    from app.models.manufacturing import MOCompletion

    mo_id, wo_id, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)
    _log(client, auth_headers, mo_id, wo_id, 1.0)
    [comp] = _completions(client, async_db_session, wo_id)

    async def _untag():
        from sqlalchemy import update
        from app.models.stock_ledger import StockLedger
        await async_db_session.execute(
            update(StockLedger).where(StockLedger.completion_id == comp.id).values(completion_id=None))
        await async_db_session.flush()
    client.portal.call(_untag)

    res = _void(client, auth_headers, mo_id, comp.id)
    assert res.status_code == 400 and "before voiding existed" in res.text


def test_void_puts_drained_warp_back_on_the_loom(client, auth_headers, async_db_session):
    """A weaving log that ran a beam dry auto-dismounts it; voiding the log returns
    the warp to the beam and the beam to the loom."""
    from app.models.location import Location
    from app.models.routing import WorkCenter
    from app.models.work_order import WorkOrder
    from app.models.batch import Batch, BeamMount, BatchConsumption
    from app.models.item import Item
    from app.services import stock_service

    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    loc = Location(code=f"LOOM-{tag}", name="Loom floor")
    wc = WorkCenter(code=f"WV-{tag}", name="Loom 1", center_type="WEAVING", node_type="MACHINE")

    async def _seed():
        async_db_session.add_all([loc, wc])
        await async_db_session.flush()
    client.portal.call(_seed)

    client.post("/api/items", json={"code": f"WV-FG-{tag}", "name": "Greige", "uom": "kg"}, headers=auth_headers)
    client.post("/api/items", json={"code": f"BEAM-{tag}", "name": "Warp beam", "uom": "kg"}, headers=auth_headers)
    client.post("/api/boms", json={
        "code": f"BOM-WV-{tag}", "item_code": f"WV-FG-{tag}", "qty": 1,
        "lines": [{"item_code": f"BEAM-{tag}", "qty": 1, "percentage": 100.0}],
    }, headers=auth_headers)
    bom = next(b for b in client.get("/api/boms", headers=auth_headers).json() if b["code"] == f"BOM-WV-{tag}")
    mo_id = client.post("/api/manufacturing-orders", json={
        "code": f"MO-WV-{tag}", "bom_id": bom["id"], "qty": 10,
        "location_code": loc.code, "source_location_code": loc.code,
    }, headers=auth_headers).json()["id"]
    wo_id = client.post("/api/work-orders", json={
        "manufacturing_order_id": mo_id, "qty": 10,
        "input_location_id": str(loc.id), "output_location_id": str(loc.id),
    }, headers=auth_headers).json()["id"]

    async def _mount():
        wo = await async_db_session.get(WorkOrder, uuid.UUID(wo_id))
        wo.work_center_id = wc.id
        beam_item = (await async_db_session.execute(select(Item).filter(Item.code == f"BEAM-{tag}"))).scalars().first()
        beam = Batch(batch_number=f"BM-{tag}", item_id=beam_item.id)
        async_db_session.add(beam)
        await async_db_session.flush()
        await stock_service.add_stock_entry(async_db_session, item_id=beam_item.id, location_id=loc.id,
                                            qty_change=3.0, reference_type="Beam Mount", reference_id="T",
                                            batch_id=beam.id)
        mount = BeamMount(batch_id=beam.id, work_center_id=wc.id, item_id=beam_item.id,
                          location_id=loc.id, qty_mounted=3.0)
        async_db_session.add(mount)
        await async_db_session.flush()
        return mount.id, beam.id
    mount_id, beam_id = client.portal.call(_mount)
    client.put(f"/api/work-orders/{wo_id}/status?status=IN_PROGRESS", headers=auth_headers)

    _log(client, auth_headers, mo_id, wo_id, 3.0)

    async def _mount_state():
        m = await async_db_session.get(BeamMount, mount_id)
        await async_db_session.refresh(m)
        links = (await async_db_session.execute(
            select(BatchConsumption.voided_at).filter(BatchConsumption.input_batch_id == beam_id))).scalars().all()
        return m.dismounted_by, links
    by, links = client.portal.call(_mount_state)
    assert by == "auto (depleted)" and links == [None]
    assert _on_hand(client, async_db_session, f"BEAM-{tag}", beam_id) == 0.0

    [comp] = _completions(client, async_db_session, wo_id)
    res = _void(client, auth_headers, mo_id, comp.id)
    assert res.status_code == 200, res.text

    by, links = client.portal.call(_mount_state)
    assert by is None                      # back on the loom
    assert len(links) == 1 and links[0]    # lot link kept, marked voided
    assert _on_hand(client, async_db_session, f"BEAM-{tag}", beam_id) == 3.0
