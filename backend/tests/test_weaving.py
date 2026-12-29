"""Loom-efficiency calculation: the pure calendar + metrics functions.

No DB — compute_run_metrics and the calendar primitives take their calendar and
their actual_kg from the caller, so the arithmetic the floor is judged on can be
pinned down directly.
"""
from datetime import date
from types import SimpleNamespace

from app.core.plant_day import plant_today
from app.services import weaving_service


# Mon-Fri, the WorkCenter default.
WEEKDAYS = [0, 1, 2, 3, 4]


def _pause(paused_on: str, resumed_on: str = None):
    return SimpleNamespace(
        paused_on=date.fromisoformat(paused_on),
        resumed_on=date.fromisoformat(resumed_on) if resumed_on else None,
    )


def _run(start_date="2026-03-02", lines=2, rate=5, target_eff=50, end_date=None):
    return SimpleNamespace(
        lines=lines,
        rate_per_line_g_min=rate,
        target_efficiency_pct=target_eff,
        start_date=date.fromisoformat(start_date),
        end_date=date.fromisoformat(end_date) if end_date else None,
    )


# ── paused_working_days ──────────────────────────────────────────────────────

def test_closed_pause_excludes_up_to_the_day_before_resume():
    """Paused Wed, resumed Fri: Wed+Thu are lost, Fri is worked again."""
    pauses = [_pause("2026-03-04", "2026-03-06")]
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, [], date(2026, 3, 13)
    ) == 2


def test_pause_spanning_a_weekend_only_counts_working_days():
    """Paused Fri, resumed Tue: Fri + Mon are lost; Sat/Sun were never working days."""
    pauses = [_pause("2026-03-06", "2026-03-10")]
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, [], date(2026, 3, 13)
    ) == 2


def test_pause_and_resume_on_the_same_day_loses_nothing():
    pauses = [_pause("2026-03-04", "2026-03-04")]
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, [], date(2026, 3, 13)
    ) == 0


def test_open_pause_runs_to_the_window_end():
    """Still paused: everything from paused_on to today is excluded."""
    pauses = [_pause("2026-03-09")]
    # Mon 9th .. Fri 13th = 5 working days.
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, [], date(2026, 3, 13)
    ) == 5


def test_pause_does_not_double_count_a_holiday():
    """A holiday inside the pause was already not a working day."""
    pauses = [_pause("2026-03-09", "2026-03-13")]  # Mon..Thu = 4 working days
    holidays = [date(2026, 3, 11)]
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, holidays, date(2026, 3, 13)
    ) == 3


def test_multiple_pause_cycles_sum():
    pauses = [
        _pause("2026-03-04", "2026-03-06"),  # Wed+Thu = 2
        _pause("2026-03-09", "2026-03-10"),  # Mon     = 1
    ]
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, [], date(2026, 3, 13)
    ) == 3


def test_pause_is_clipped_to_the_window_end():
    """A pause opened after the run's window closed costs nothing."""
    pauses = [_pause("2026-03-16")]
    assert weaving_service.paused_working_days(
        pauses, WEEKDAYS, [], date(2026, 3, 13)
    ) == 0


def test_no_pauses_is_zero():
    assert weaving_service.paused_working_days([], WEEKDAYS, [], date(2026, 3, 13)) == 0


# ── compute_run_metrics with pauses ──────────────────────────────────────────

def test_elapsed_days_exclude_the_paused_window():
    """The whole point: a deprioritized WO stops accruing elapsed working days.

    Run starts Mon 2nd, today is Fri 13th → Mon 2nd..Thu 12th fully elapsed = 9
    working days (today itself never counts). Paused Mon 9th and never resumed →
    Mon 9th..Thu 12th are excluded, leaving 5.
    """
    run = _run(start_date="2026-03-02")
    metrics = weaving_service.compute_run_metrics(
        run, actual_kg=50.0, weekdays=WEEKDAYS, holidays=[], today=date(2026, 3, 13),
        pauses=[_pause("2026-03-09")],
    )
    assert metrics["elapsed_working_days"] == 5
    assert metrics["paused_working_days"] == 4
    # 2 lines * 5 g/min * 1440 min = 14.4 kg/day at 100%.
    assert metrics["theoretical_100_kg"] == 72.0
    assert metrics["efficiency_pct"] == 69.4  # 50 / 72
    assert metrics["is_paused"] is True


def test_efficiency_is_frozen_while_paused():
    """Same run, same output, two different 'today's while paused: identical %.

    Without the pause the second reading would drop, punishing the WO for days it
    was deliberately not being woven.
    """
    run = _run(start_date="2026-03-02")
    pauses = [_pause("2026-03-09")]
    first = weaving_service.compute_run_metrics(
        run, 50.0, WEEKDAYS, [], date(2026, 3, 10), pauses=pauses)
    later = weaving_service.compute_run_metrics(
        run, 50.0, WEEKDAYS, [], date(2026, 3, 13), pauses=pauses)
    assert first["elapsed_working_days"] == later["elapsed_working_days"] == 5
    assert first["efficiency_pct"] == later["efficiency_pct"]


def test_unpaused_run_counts_only_fully_elapsed_days():
    """No pauses: Mon 2nd..Thu 12th = 9 days. Fri 13th is today, still in progress."""
    run = _run(start_date="2026-03-02")
    metrics = weaving_service.compute_run_metrics(
        run, 50.0, WEEKDAYS, [], date(2026, 3, 13))
    assert metrics["elapsed_working_days"] == 9
    assert metrics["paused_working_days"] == 0
    assert metrics["theoretical_100_kg"] == 129.6
    assert metrics["efficiency_pct"] == 38.6  # 50 / 129.6
    assert metrics["is_paused"] is False


def test_the_current_day_never_counts():
    """A run started yesterday has one elapsed day, not two.

    Runs are stored at date grain with no machine clock behind them, so today is an
    unknown fraction of a day. Charging it whole is what made a loom on its first
    day read at half its real efficiency.
    """
    run = _run(start_date="2026-03-11")  # Wed
    metrics = weaving_service.compute_run_metrics(
        run, 14.4, WEEKDAYS, [], date(2026, 3, 12))  # Thu
    assert metrics["elapsed_working_days"] == 1
    assert metrics["theoretical_100_kg"] == 14.4
    assert metrics["efficiency_pct"] == 100.0
    assert metrics["actual_daily_rate_kg"] == 14.4


def test_a_run_on_its_first_day_reports_no_efficiency():
    """Started today: nothing has elapsed, so there is no denominator to divide by.

    None, not 0% — the loom is not failing, it has not been measured yet.
    """
    run = _run(start_date="2026-03-11")
    metrics = weaving_service.compute_run_metrics(
        run, 5.0, WEEKDAYS, [], date(2026, 3, 11))
    assert metrics["elapsed_working_days"] == 0
    assert metrics["efficiency_pct"] is None
    assert metrics["actual_daily_rate_kg"] is None
    assert metrics["on_target"] is None


def test_a_closed_run_excludes_its_end_date():
    """Mon 2nd → stopped Fri 6th: the stopping day was cut short at an unknown hour,
    so it is excluded exactly like a running run's today. 4 days, not 5.

    Today moving on afterwards must not change a closed run's numbers.
    """
    run = _run(start_date="2026-03-02", end_date="2026-03-06")
    metrics = weaving_service.compute_run_metrics(
        run, 50.0, WEEKDAYS, [], date(2026, 3, 20))
    assert metrics["elapsed_working_days"] == 4
    assert metrics["theoretical_100_kg"] == 57.6


def test_fully_paused_run_reports_no_efficiency_rather_than_zero():
    """Paused on its own start date: no elapsed day has ever counted.

    efficiency must be None (unknown), not 0% — the same guard the pre-pause code
    used for a run started today.
    """
    run = _run(start_date="2026-03-02")
    metrics = weaving_service.compute_run_metrics(
        run, 0.0, WEEKDAYS, [], date(2026, 3, 13), pauses=[_pause("2026-03-02")])
    assert metrics["elapsed_working_days"] == 0
    assert metrics["efficiency_pct"] is None
    assert metrics["actual_daily_rate_kg"] is None
    assert metrics["on_target"] is None


def test_closing_statuses_exclude_delivered():
    """DELIVERED means "plan qty met, order still open" — the loom may still be weaving.

    Only an explicit close stops a run. Pinned because folding DELIVERED in here would
    silently stop runs on every MO that hits its planned quantity.
    """
    assert "COMPLETED" in weaving_service.CLOSING_WO_STATUSES
    assert "CANCELLED" in weaving_service.CLOSING_WO_STATUSES
    assert "DELIVERED" not in weaving_service.CLOSING_WO_STATUSES
    assert "IN_PROGRESS" not in weaving_service.CLOSING_WO_STATUSES


def test_stop_run_closes_the_open_pause_interval():
    """Stopping a parked run must close its interval, or it reports paused forever."""
    import asyncio
    from types import SimpleNamespace as NS

    run = NS(status="PAUSED", end_date=None, id="r1")
    pause = _pause("2026-03-09")

    async def fake_open_pause(db, run_id):
        return pause

    real = weaving_service.open_pause
    weaving_service.open_pause = fake_open_pause
    try:
        asyncio.run(weaving_service.stop_run(None, run, username="tester"))
    finally:
        weaving_service.open_pause = real

    assert run.status == "DONE"
    assert run.end_date == plant_today()
    assert pause.resumed_on == run.end_date
    assert pause.resumed_by == "tester"


def test_stop_run_leaves_an_unpaused_run_alone_apart_from_closing_it():
    import asyncio
    from types import SimpleNamespace as NS

    run = NS(status="RUNNING", end_date=None, id="r2")
    asyncio.run(weaving_service.stop_run(None, run, username="tester"))
    assert run.status == "DONE" and run.end_date == plant_today()


def test_stop_run_keeps_an_existing_end_date():
    """A run already stamped with an end date keeps it — don't rewrite history."""
    import asyncio
    from types import SimpleNamespace as NS

    run = NS(status="RUNNING", end_date=date(2026, 3, 10), id="r3")
    asyncio.run(weaving_service.stop_run(None, run, username="tester"))
    assert run.end_date == date(2026, 3, 10)


def test_stop_runs_requires_a_target():
    import asyncio
    import pytest

    with pytest.raises(ValueError):
        asyncio.run(weaving_service.stop_runs(None, username="tester"))


def test_at_most_one_open_pause_per_run(db_session):
    """The DB, not just the API, refuses a second open pause on one run.

    The endpoint checks run.status before inserting, which is check-then-write: two
    operators hitting Pause on the same card would both pass the check. The partial
    unique index is what actually stops the run losing its days twice.
    """
    import uuid as _uuid
    import pytest
    from sqlalchemy.exc import IntegrityError
    from app.models.weaving import WeavingRun, WeavingRunPause
    from app.models.routing import WorkCenter
    from app.models.manufacturing import ManufacturingOrder

    wc = db_session.query(WorkCenter).first()
    mo = db_session.query(ManufacturingOrder).first()
    if not wc or not mo:
        pytest.skip("needs a seeded work center + manufacturing order")

    run = WeavingRun(
        work_center_id=wc.id, mo_id=mo.id, lines=2, rate_per_line_g_min=5,
        target_efficiency_pct=50, start_date=date(2026, 3, 2), status="PAUSED",
    )
    db_session.add(run)
    db_session.flush()

    db_session.add(WeavingRunPause(run_id=run.id, paused_on=date(2026, 3, 9)))
    db_session.flush()

    # Second OPEN pause on the same run — must be rejected.
    db_session.add(WeavingRunPause(run_id=run.id, paused_on=date(2026, 3, 10)))
    with pytest.raises(IntegrityError):
        db_session.flush()
    db_session.rollback()


def test_resumed_run_accrues_again():
    """Paused Mon 9th, resumed Wed 11th: only Mon+Tue lost out of the 9 elapsed."""
    run = _run(start_date="2026-03-02")
    metrics = weaving_service.compute_run_metrics(
        run, 50.0, WEEKDAYS, [], date(2026, 3, 13),
        pauses=[_pause("2026-03-09", "2026-03-11")],
    )
    assert metrics["elapsed_working_days"] == 7
    assert metrics["paused_working_days"] == 2
    assert metrics["is_paused"] is False


def test_patch_payload_cannot_carry_run_lifecycle():
    # Status/end_date move only through /stop, /pause, /resume (weaving_monitor.stop gate).
    from app.schemas import WeavingRunUpdate
    data = WeavingRunUpdate(status="DONE", end_date="2026-01-01", lines=4).model_dump(exclude_unset=True)
    assert data == {"lines": 4}


def test_monitor_export_is_one_row_per_run_narrowed_like_the_screen(user_factory, client, auth_headers, async_db_session):
    import io
    import uuid as _uuid
    from openpyxl import load_workbook
    from app.models.weaving import WeavingRun
    from app.models.routing import WorkCenter
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    mo_id, _wo_id, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)
    tag = _uuid.uuid4().hex[:6].upper()

    async def _seed():
        typ = WorkCenter(code=f"WVX-T-{tag}", name="Weaving", center_type="WEAVING", node_type="TYPE")
        async_db_session.add(typ); await async_db_session.flush()
        grp = WorkCenter(code=f"WVX-G-{tag}", name=f"Grp {tag}", center_type="WEAVING", node_type="GROUP", parent_id=typ.id)
        async_db_session.add(grp); await async_db_session.flush()
        busy = WorkCenter(code=f"WVX-A-{tag}", name="Loom A", center_type="WEAVING", node_type="MACHINE", parent_id=grp.id)
        idle = WorkCenter(code=f"WVX-B-{tag}", name="Loom B", center_type="WEAVING", node_type="MACHINE", parent_id=grp.id)
        async_db_session.add_all([busy, idle]); await async_db_session.flush()
        async_db_session.add(WeavingRun(work_center_id=busy.id, mo_id=_uuid.UUID(mo_id), lines=2,
                                        rate_per_line_g_min=5, target_efficiency_pct=50,
                                        start_date=date(2026, 3, 2), status="RUNNING"))
        await async_db_session.flush()
        return str(grp.id)
    grp_id = client.portal.call(_seed)

    _, viewer = user_factory(["weaving_monitor.view"], "loom-viewer")
    assert client.get("/api/weaving/monitor/export", headers=viewer).status_code == 403

    def machines(**q):
        res = client.get("/api/weaving/monitor/export", params={"group_id": grp_id, **q}, headers=auth_headers)
        assert res.status_code == 200, res.text
        rows = list(load_workbook(io.BytesIO(res.content)).active.iter_rows(values_only=True))
        h = rows[0]
        assert "Pause Note" in h
        return [(r[h.index("Machine")], r[h.index("Run")]) for r in rows[1:]]

    assert sorted(machines()) == [(f"WVX-A-{tag}", "Running"), (f"WVX-B-{tag}", None)]
    assert machines(running_only="true") == [(f"WVX-A-{tag}", "Running")]


def test_paused_reason_reads_the_open_pause_note():
    """The paused badge shows the note typed on the open pause, not an old one."""
    from app.api.weaving import _paused_reason
    old = SimpleNamespace(paused_on=date(2026, 3, 2), resumed_on=date(2026, 3, 3), reason="old")
    open_ = SimpleNamespace(paused_on=date(2026, 3, 9), resumed_on=None, reason="Waiting for warp")
    assert _paused_reason([old, open_]) == "Waiting for warp"
    assert _paused_reason([old]) is None


def test_monitor_lists_knitting_machines(client, auth_headers, async_db_session):
    # Crochet machines are typed KNITTING in routing; they're still looms to the monitor.
    import uuid as _uuid
    from app.models.routing import WorkCenter
    tag = _uuid.uuid4().hex[:6].upper()

    async def _seed():
        typ = WorkCenter(code=f"KN-T-{tag}", name="Knitting", center_type="KNITTING", node_type="TYPE")
        async_db_session.add(typ); await async_db_session.flush()
        async_db_session.add(WorkCenter(code=f"KN-M-{tag}", name="Crochet 1", center_type="KNITTING",
                                        node_type="MACHINE", parent_id=typ.id))
        await async_db_session.flush()
    client.portal.call(_seed)

    res = client.get("/api/weaving/monitor", headers=auth_headers)
    assert res.status_code == 200, res.text
    assert f"KN-M-{tag}" in [m["code"] for m in res.json()["machines"]]


def test_actual_kg_counts_whole_jakarta_days(client, auth_headers, async_db_session):
    """Run 2-3 March: output from 00:00 on the 2nd to 24:00 on the 3rd, Jakarta time.
    Compared as UTC days it lost everything logged before 07:00 on the first day."""
    import uuid as _uuid
    from datetime import datetime
    from app.models.manufacturing import MOCompletion
    from app.models.routing import WorkCenter
    from app.models.weaving import WeavingRun
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    mo_id, _wo_id, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)

    async def _total():
        wc = WorkCenter(code=f"WVD-{_uuid.uuid4().hex[:6]}", name="Loom", center_type="WEAVING", node_type="MACHINE")
        async_db_session.add(wc); await async_db_session.flush()
        for kg, utc in (
            (1, datetime(2026, 3, 1, 16, 59)),   # 1 Mar 23:59 WIB, before the run
            (2, datetime(2026, 3, 1, 17, 0)),    # 2 Mar 00:00, first minute
            (4, datetime(2026, 3, 3, 16, 59)),   # 3 Mar 23:59, last minute
            (8, datetime(2026, 3, 3, 17, 0)),    # 4 Mar 00:00, after the run
        ):
            async_db_session.add(MOCompletion(mo_id=_uuid.UUID(mo_id), work_center_id=wc.id,
                                              qty_completed=kg, created_at=utc))
        await async_db_session.flush()
        runs = [WeavingRun(work_center_id=wc.id, mo_id=_uuid.UUID(mo_id), lines=2, rate_per_line_g_min=5,
                           target_efficiency_pct=50, start_date=date(2026, 3, 2), **kw) for kw in (
            {"end_date": date(2026, 3, 3)},
            {},                                                          # still running
            {"end_date": date(2026, 3, 3), "actual_qty_override": 99},
        )]
        nothing_logged = WeavingRun(work_center_id=wc.id, mo_id=_uuid.UUID(mo_id), lines=2, rate_per_line_g_min=5,
                                    target_efficiency_pct=50, start_date=date(2026, 4, 1))
        runs.append(nothing_logged)
        async_db_session.add_all(runs); await async_db_session.flush()
        kg = await weaving_service.sum_actual_kg(async_db_session, runs)
        return [kg[r.id] for r in runs]

    assert client.portal.call(_total) == [6, 14, 99, 0]
