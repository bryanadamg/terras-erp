"""Voiding a wrongly entered pack event: every stock row it wrote is reversed,
and its log lines and cartons are gone, so the packer can log the right one."""
from tests.test_packing_reject import _box, _balance, packing_setup  # noqa: F401  (fixture)


def _log(client, auth_headers, po):
    box = _box(client, auth_headers)
    res = client.post(f"/api/packing/{po['id']}/complete", json={
        "qty": 24, "boxes": [6, 6, 6, 6], "box_weights": [6, 6, 6, 6],
        "box_packaging_type_ids": [box] * 4, "qty_rejected": 6, "reject_reason": "offcuts",
    }, headers=auth_headers)
    assert res.status_code == 200, res.text
    return res.json()


def test_void_puts_every_movement_back(client, auth_headers, user_factory, packing_setup):
    item, po, locs = packing_setup["item"], packing_setup["po"], packing_setup["locs"]
    comp = _log(client, auth_headers, po)["completions"][0]
    url = f"/api/packing/{po['id']}/completions/{comp['id']}/void"

    _, packer = user_factory(["packing_order.log", "packing_order.view"], "void-packer")
    assert client.post(url, json={"reason": "wrong qty"}, headers=packer).status_code == 403
    assert client.post(url, json={"reason": "  "}, headers=auth_headers).status_code == 400

    res = client.post(url, json={"reason": "wrong qty"}, headers=auth_headers)
    assert res.status_code == 200, res.text
    fresh = res.json()
    assert fresh["completions"] == []
    assert fresh["packed_units"] == []
    assert float(fresh["qty_packed"]) == 0.0
    assert float(fresh["qty_rejected"]) == 0.0
    # Drawn bulk is back on the source bin; cartons and scrap are gone.
    assert _balance(client, auth_headers, item["id"], locs["PACK-SRC"]) == 30.0
    assert _balance(client, auth_headers, item["id"], locs["PACK-OUT"]) == 0.0
    assert _balance(client, auth_headers, item["id"], locs["PACK-REJ"]) == 0.0

    # The right figure can be logged straight after.
    assert float(_log(client, auth_headers, po)["qty_packed"]) == 24.0


def test_void_refused_once_a_carton_has_moved_on(client, auth_headers, packing_setup):
    po = packing_setup["po"]
    fresh = _log(client, auth_headers, po)
    comp = fresh["completions"][0]
    carton = fresh["packed_units"][0]
    r = client.post(f"/api/packing/{po['id']}/completions/{comp['id']}/reject",
                    json={"packed_unit_ids": [carton["id"]], "reason": "torn"}, headers=auth_headers)
    assert r.status_code == 200, r.text

    r = client.post(f"/api/packing/{po['id']}/completions/{comp['id']}/void",
                    json={"reason": "wrong"}, headers=auth_headers)
    assert r.status_code == 400
    assert "undo that first" in r.json()["detail"]


def test_void_refused_on_a_closed_order(client, auth_headers, packing_setup):
    po = packing_setup["po"]
    comp = _log(client, auth_headers, po)["completions"][0]
    assert client.put(f"/api/packing/{po['id']}", json={"status": "COMPLETED"},
                      headers=auth_headers).status_code == 200
    r = client.post(f"/api/packing/{po['id']}/completions/{comp['id']}/void",
                    json={"reason": "wrong"}, headers=auth_headers)
    assert r.status_code == 400
    assert "closed" in r.json()["detail"]
