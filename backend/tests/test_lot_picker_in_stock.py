"""Plant-wide lot pickers ask for `in_stock=true`: lots with stock are chosen before
the limit, so an old lot still on hand isn't pushed out by newer used-up ones."""
import uuid

from tests.test_lot_location_scope import _seed_tree


def test_in_stock_and_search_are_decided_before_the_limit(client, auth_headers):
    suffix = uuid.uuid4().hex[:6].upper()
    _, bin_, _ = _seed_tree(suffix)
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"PICK-{suffix}", "name": "Pick", "uom": "kg", "lot_tracked": True},
                       headers=auth_headers).json()
    held = client.post("/api/batches", json={"item_id": item["id"], "qty": 5, "location_id": bin_}, headers=auth_headers)
    assert held.status_code == 200, held.text
    for _ in range(3):  # newer lots with nothing on hand
        r = client.post("/api/batches", json={"item_id": item["id"], "qty": 0}, headers=auth_headers)
        assert r.status_code == 200, r.text

    def lots(**params):
        res = client.get("/api/batches", params={"item_id": item["id"], **params}, headers=auth_headers)
        assert res.status_code == 200, res.text
        return [b["id"] for b in res.json()]

    assert len(lots(limit=10)) == 4
    # limit=1 can only be the held lot if the filter runs before the limit.
    assert lots(limit=1, in_stock="true") == [held.json()["id"]]
    assert lots(search=held.json()["batch_number"]) == [held.json()["id"]]
