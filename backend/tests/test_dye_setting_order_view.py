"""A role holding only Dye Order / Setting Order view reads the Dyeing / Setting
Orders tabs (both page through GET /work-orders), but only those tabs."""


def test_dye_and_setting_order_view_read_their_own_tab_only(user_factory, client):
    _, dyer = user_factory(["dye_order.view"], "dyer")
    _, setter = user_factory(["setting_order.view"], "setter")
    url = "/api/work-orders"
    assert client.get(url, params={"center_type": "DYEING"}, headers=dyer).status_code == 200
    assert client.get(url, params={"center_type": "dyeing"}, headers=dyer).status_code == 200
    assert client.get(url, params={"center_type": "SETTING"}, headers=dyer).status_code == 403
    assert client.get(url, headers=dyer).status_code == 403
    assert client.get(url, params={"center_type": "SETTING"}, headers=setter).status_code == 200
    assert client.get(url, params={"center_type": "DYEING"}, headers=setter).status_code == 403
