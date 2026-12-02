"""The Dyeing Monitor's Start/Stop have their own codes, not work_order.log."""
from tests.test_dyeing_output_lot import _setup_dyeing_wo


def test_start_and_stop_follow_the_dyeing_monitor_codes(user_factory, client, auth_headers, async_db_session):
    _mo, _wo, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=2)
    _, logger = user_factory(["work_order.log"], "logger")
    _, clock = user_factory(["dyeing_monitor.start", "dyeing_monitor.stop"], "clock")

    # work_order.log alone no longer runs the vessel clock…
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/start", json={}, headers=logger).status_code == 403
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={}, headers=logger).status_code == 403

    # …the monitor codes do, without work_order.log.
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/start", json={}, headers=clock).status_code == 200
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={}, headers=clock).status_code == 200

    # QC recording a shade on a bath already closed still only needs work_order.log.
    res = client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={"shade_result": "PASS"}, headers=logger)
    assert res.status_code == 200, res.text
