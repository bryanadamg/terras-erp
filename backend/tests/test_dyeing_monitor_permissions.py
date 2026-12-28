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


def test_recording_a_shade_needs_only_its_own_code_and_leaves_the_bath_open(user_factory, client, auth_headers, async_db_session):
    _mo, wo_id, run_ids = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=2)
    _, qc = user_factory(["dye_order.record_shade"], "qc")
    _, clock = user_factory(["dyeing_monitor.start", "dyeing_monitor.stop"], "clock")
    url = f"/api/dyeing-runs/{run_ids[0]}"

    assert client.post(f"{url}/start", json={}, headers=clock).status_code == 200
    assert client.post(f"{url}/shade", json={"shade_result": "PASS"}, headers=clock).status_code == 403
    assert client.post(f"{url}/shade", json={}, headers=qc).status_code == 422
    res = client.post(f"{url}/shade", json={"shade_result": "REWORK", "shade_notes": "too red"}, headers=qc)
    assert res.status_code == 200, res.text
    assert (res.json()["shade_result"], res.json()["completed_at"], res.json()["status"]) == ("REWORK", None, "IN_PROGRESS")
    assert client.post(f"{url}/shade", json={"shade_result": "PASS"}, headers=qc).status_code == 400

    # The monitor still stops it, and the stop leaves the shade alone.
    res = client.post(f"{url}/complete", json={}, headers=clock)
    assert res.status_code == 200, res.text
    assert res.json()["completed_at"] is not None
    assert (res.json()["shade_result"], res.json()["shade_notes"]) == ("REWORK", "too red")

    # A bath nobody stopped under a finished WO takes its shade too.
    assert client.put(f"/api/work-orders/{wo_id}/status?status=COMPLETED", headers=auth_headers).status_code == 200
    res = client.post(f"/api/dyeing-runs/{run_ids[1]}/shade", json={"shade_result": "PASS"}, headers=qc)
    assert res.status_code == 200, res.text
