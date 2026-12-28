"""The Dyeing Monitor's Start/Stop have their own codes, not work_order.log."""
from tests.test_dyeing_output_lot import _setup_dyeing_wo


def test_start_and_stop_follow_the_dyeing_monitor_codes(user_factory, client, auth_headers, async_db_session):
    _mo, _wo, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=2)
    _, logger = user_factory(["work_order.log"], "logger")
    _, qc = user_factory(["dye_order.record_shade"], "qc")
    _, clock = user_factory(["dyeing_monitor.start", "dyeing_monitor.stop"], "clock")

    # work_order.log alone no longer runs the vessel clock…
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/start", json={}, headers=logger).status_code == 403
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={}, headers=logger).status_code == 403

    # …the monitor codes do, without work_order.log.
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/start", json={}, headers=clock).status_code == 200
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={}, headers=clock).status_code == 200

    # QC recording a shade on a bath already closed needs only its own code…
    assert client.post(f"/api/dyeing-runs/{run_ids[1]}/complete", json={"shade_result": "PASS"}, headers=qc).status_code == 403
    res = client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={"shade_result": "PASS"}, headers=qc)
    assert res.status_code == 200, res.text
    # …and work_order.log alone no longer reaches it at all.
    assert client.post(f"/api/dyeing-runs/{run_ids[1]}/complete", json={"shade_result": "PASS"}, headers=logger).status_code == 403


def test_bath_setup_and_setting_runs_follow_their_own_codes(user_factory, client, auth_headers, async_db_session):
    from tests.test_dyeing_output_lot import _setup_dyeing_wo
    _mo, _wo, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=1)
    _, logger = user_factory(["work_order.log"], "logger")
    _, dyer = user_factory(["dye_order.edit"], "dyer")
    body = {"volume_air_liters": 900}
    assert client.patch(f"/api/dyeing-runs/{run_ids[0]}/bath", json=body, headers=logger).status_code == 403
    assert client.patch(f"/api/dyeing-runs/{run_ids[0]}/bath", json=body, headers=dyer).status_code != 403
    assert client.post("/api/setting-runs", json={}, headers=logger).status_code == 403


def test_set_rate_is_its_own_dyeing_monitor_code(user_factory, client, auth_headers, async_db_session):
    _mo, _wo, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=1)
    _, monitor = user_factory(["dyeing_monitor.view", "dyeing_monitor.set_rate"], "rater")
    _, dyer = user_factory(["dye_order.edit"], "dyer")
    url = f"/api/dyeing-runs/{run_ids[0]}/rate"
    assert client.patch(url, json={"yards_per_min": 30}, headers=monitor).status_code == 200
    # Bath setup no longer carries the monitor's rate with it.
    assert client.patch(url, json={"yards_per_min": 30}, headers=dyer).status_code == 403


def test_stop_closes_a_bath_but_only_record_shade_writes_a_shade(user_factory, client, auth_headers, async_db_session):
    _mo, _wo, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=2)
    _, clock = user_factory(["dyeing_monitor.start", "dyeing_monitor.stop"], "clock")
    _, both = user_factory(["dyeing_monitor.stop", "dye_order.record_shade"], "both")
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={"shade_result": "PASS"}, headers=clock).status_code == 403
    assert client.post(f"/api/dyeing-runs/{run_ids[0]}/complete", json={}, headers=clock).status_code == 200
    res = client.post(f"/api/dyeing-runs/{run_ids[1]}/complete", json={"shade_result": "PASS"}, headers=both)
    assert res.status_code == 200, res.text


def test_record_shade_alone_reaches_a_bath_its_finished_wo_closed(user_factory, client, auth_headers, async_db_session):
    """The monitor can't stop a bath under a finished WO, so QC must not need it to."""
    _mo, wo_id, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=1)
    _, qc = user_factory(["dye_order.record_shade"], "qc")
    url = f"/api/dyeing-runs/{run_ids[0]}/complete"

    res = client.post(url, json={"shade_result": "PASS"}, headers=qc)
    assert res.status_code == 403
    assert "Dyeing Monitor" in res.json()["detail"]

    assert client.put(f"/api/work-orders/{wo_id}/status?status=COMPLETED", headers=auth_headers).status_code == 200
    res = client.post(url, json={"shade_result": "PASS"}, headers=qc)
    assert res.status_code == 200, res.text
    assert res.json()["shade_result"] == "PASS"
