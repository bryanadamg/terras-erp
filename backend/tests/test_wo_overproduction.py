"""A WO cut larger than its MO on purpose (expected production excess): the MO
keeps running to the WO qty instead of going DELIVERED at its own qty."""
import uuid

from tests.test_dyeing_output_lot import _setup_dyeing_wo, _log
from tests.test_void_log import _status


def test_mo_follows_a_larger_wo_qty(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.work_order import WorkOrder

    mo_id, wo_id, _ = _setup_dyeing_wo(client, auth_headers, async_db_session, wo_qty=2.0, runs=2)

    async def _grow_wo():
        (await async_db_session.get(WorkOrder, uuid.UUID(wo_id))).qty = 4.0
        await async_db_session.flush()
    client.portal.call(_grow_wo)

    _log(client, auth_headers, mo_id, wo_id, 2.0)   # MO qty met, WO qty not
    assert _status(client, async_db_session, ManufacturingOrder, mo_id) == "IN_PROGRESS"
    assert _status(client, async_db_session, WorkOrder, wo_id) == "IN_PROGRESS"

    _log(client, auth_headers, mo_id, wo_id, 2.0)   # past MO qty + 10% tolerance: still allowed
    assert _status(client, async_db_session, ManufacturingOrder, mo_id) == "DELIVERED"
    assert _status(client, async_db_session, WorkOrder, wo_id) == "COMPLETED"
