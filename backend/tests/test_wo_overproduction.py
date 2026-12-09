"""A WO cut larger than its MO on purpose (expected production excess): the MO
and WO run to the full WO qty — neither closes at the MO qty, nor a weighing
tolerance early (prod trial PR-2026-11-00007: MO 26.856, WO 30, 10% tolerance,
closed at 27)."""
import uuid

from sqlalchemy import select

from tests.test_dyeing_output_lot import _setup_dyeing_wo, _log
from tests.test_void_log import _status


def test_mo_and_wo_run_to_a_larger_wo_qty(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.work_order import WorkOrder
    from app.models.settings import CompanyProfile

    mo_id, wo_id, _ = _setup_dyeing_wo(client, auth_headers, async_db_session, wo_qty=27.0, runs=2)

    async def _overcut():
        (await async_db_session.get(WorkOrder, uuid.UUID(wo_id))).qty = 30.0
        profile = (await async_db_session.execute(select(CompanyProfile).limit(1))).scalars().first()
        if profile is None:
            profile = CompanyProfile(name="Test Co")
            async_db_session.add(profile)
        profile.measurement_tolerance_pct = 10.0
        await async_db_session.flush()
    client.portal.call(_overcut)

    _log(client, auth_headers, mo_id, wo_id, 27.0)   # MO qty met, and 30 - 10%
    assert _status(client, async_db_session, ManufacturingOrder, mo_id) == "IN_PROGRESS"
    assert _status(client, async_db_session, WorkOrder, wo_id) == "IN_PROGRESS"

    _log(client, auth_headers, mo_id, wo_id, 3.0)    # past MO qty + 10% cap: still allowed
    assert _status(client, async_db_session, ManufacturingOrder, mo_id) == "DELIVERED"
    assert _status(client, async_db_session, WorkOrder, wo_id) == "COMPLETED"
