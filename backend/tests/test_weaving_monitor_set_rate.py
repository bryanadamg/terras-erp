"""The Weaving Monitor's target / lines / rate edits follow weaving_monitor.set_rate,
not work_order.edit, so a role given monitor rights sees them (the Dyeing Monitor's
Set Rate had the same gap). The actual-qty override stays a work order edit."""
from tests.test_beam_prep import _seed_beam


def test_weaving_run_rate_edits_follow_the_monitor_code(user_factory, client, auth_headers, async_db_session):
    from tests.test_dyeing_output_lot import _setup_dyeing_wo
    mo_id, _wo, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)
    loom_id, beam_id = _seed_beam(client, async_db_session)
    assert client.post(f"/api/work-centers/{loom_id}/beam-mounts", json={"batch_id": beam_id, "prep": {
        "prep_type": "DRAW_IN", "ends": 3200, "operator": "Pak Udin"}}, headers=auth_headers).status_code == 200
    assert client.post(f"/api/work-centers/{loom_id}/loom-prep", json={"status": "DRAW_IN"}, headers=auth_headers).status_code == 200
    assert client.post(f"/api/work-centers/{loom_id}/loom-prep", json={"status": "TUNING", "tuner_name": "Pak Joko"}, headers=auth_headers).status_code == 200
    res = client.post("/api/weaving-runs", json={"work_center_id": loom_id, "mo_id": mo_id,
                                                 "start_date": "2026-11-24"}, headers=auth_headers)
    assert res.status_code == 200, res.text
    url = f"/api/weaving-runs/{res.json()['id']}"

    _, rater = user_factory(["weaving_monitor.view", "weaving_monitor.set_rate"], "rater")
    _, editor = user_factory(["work_order.edit"], "editor")
    for body in ({"rate_per_line_g_min": 1.25}, {"lines": 4}, {"target_efficiency_pct": 85}):
        assert client.patch(url, json=body, headers=rater).status_code == 200, body
        assert client.patch(url, json=body, headers=editor).status_code == 403, body
    assert client.patch(url, json={"actual_qty_override": 12}, headers=rater).status_code == 403
    assert client.patch(url, json={"actual_qty_override": 12}, headers=editor).status_code == 200
