"""Kartu Kerja (print_card) and bag labels (print_label) are separate grants."""


def test_card_and_label_print_are_separate_grants(user_factory, client):
    _, labeller = user_factory(["work_order.print_label"], "labeller")
    _, carder = user_factory(["work_order.print_card"], "carder")
    url = "/api/work-orders/mark-printed-bulk"
    assert client.post(url, json={"ids": [], "kind": "labels"}, headers=labeller).status_code == 200
    assert client.post(url, json={"ids": [], "kind": "card"}, headers=labeller).status_code == 403
    assert client.post(url, json={"ids": [], "kind": "card"}, headers=carder).status_code == 200
    assert client.post(url, json={"ids": [], "kind": "labels"}, headers=carder).status_code == 403


def test_single_print_stamp_holds_the_work_center_scope(user_factory, client, auth_headers, async_db_session):
    """card_printed_at drives the floor's `unprinted` filter, so a role scoped to
    another work-center type must not stamp it — same wall as the bulk route."""
    from tests.test_setting_run_bulk import _setup

    wo, _ = _setup(client, auth_headers, async_db_session)
    _, weaver = user_factory(["work_order.print_card"], "weaver", allowed_work_center_types=["WEAVING"])
    _, setter = user_factory(["work_order.print_card"], "setter", allowed_work_center_types=["SETTING"])
    url = f"/api/work-orders/{wo}/mark-printed?kind=card"
    assert client.post(url, headers=weaver).status_code == 403
    assert client.post(url, headers=setter).status_code == 200
