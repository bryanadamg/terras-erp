"""Cancelling an MO or a production run stops the whole order: child MOs and their
open work orders are cancelled too, finished work is left alone."""
import uuid


def _seed_child(client, session, root_id, run_id=None):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.work_order import WorkOrder

    async def _go():
        root = await session.get(ManufacturingOrder, uuid.UUID(root_id))
        if run_id:
            root.production_run_id = uuid.UUID(run_id)
        child = ManufacturingOrder(code=f"MO-CX-{uuid.uuid4().hex[:6]}", bom_id=root.bom_id,
                                   item_id=root.item_id, qty=1, parent_mo_id=root.id,
                                   production_run_id=root.production_run_id)  # as mrp_service creates them
        session.add(child)
        await session.flush()
        open_wo = WorkOrder(manufacturing_order_id=child.id, name="child step", code=f"WO-CX-{uuid.uuid4().hex[:6]}")
        done_wo = WorkOrder(manufacturing_order_id=child.id, name="done step", code=f"WO-CD-{uuid.uuid4().hex[:6]}",
                            status="COMPLETED")
        session.add_all([open_wo, done_wo])
        await session.flush()
        return str(child.id), str(open_wo.id), str(done_wo.id)
    return client.portal.call(_go)


def _status(client, session, model, id_):
    async def _go():
        row = await session.get(model, uuid.UUID(id_))
        await session.refresh(row)
        return row.status
    return client.portal.call(_go)


def test_cancelling_an_mo_cancels_its_children_and_open_work_orders(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.work_order import WorkOrder
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    root_id, root_wo, _ = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=1)
    child_id, open_wo, done_wo = _seed_child(client, async_db_session, root_id)

    res = client.put(f"/api/manufacturing-orders/{root_id}/status?status=CANCELLED", headers=auth_headers)
    assert res.status_code == 200, res.text
    assert _status(client, async_db_session, ManufacturingOrder, child_id) == "CANCELLED"
    assert _status(client, async_db_session, WorkOrder, root_wo) == "CANCELLED"
    assert _status(client, async_db_session, WorkOrder, open_wo) == "CANCELLED"
    assert _status(client, async_db_session, WorkOrder, done_wo) == "COMPLETED"


def test_cancelling_a_run_cancels_its_mos(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.production_run import ProductionRun
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    root_id, _wo, _ = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)

    async def _run():
        pr = ProductionRun(code=f"PR-CX-{uuid.uuid4().hex[:6]}")
        async_db_session.add(pr)
        await async_db_session.flush()
        return str(pr.id)
    pr_id = client.portal.call(_run)
    child_id, _open, _done = _seed_child(client, async_db_session, root_id, run_id=pr_id)

    res = client.put(f"/api/production-runs/{pr_id}/status?status=CANCELLED", headers=auth_headers)
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "CANCELLED"
    assert _status(client, async_db_session, ManufacturingOrder, root_id) == "CANCELLED"
    assert _status(client, async_db_session, ManufacturingOrder, child_id) == "CANCELLED"


def test_cancelling_an_mo_needs_the_close_permission(user_factory, client, auth_headers, async_db_session):
    from tests.test_dyeing_output_lot import _setup_dyeing_wo
    root_id, _wo, _ = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)
    _, editor = user_factory(["manufacturing_order.edit"], "mo-editor")
    assert client.put(f"/api/manufacturing-orders/{root_id}/status?status=CANCELLED", headers=editor).status_code == 403
