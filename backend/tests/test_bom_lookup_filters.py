"""/boms and /boms/lookup fetch by id, by produced item and by search — screens ask
for the recipes they show instead of the whole (tens of MB, post-migration) table."""
import uuid


def _bom(client, auth_headers, tag, suffix, fg_code, rm_code):
    r = client.post("/api/boms", json={
        "code": f"BOM-LF-{tag}{suffix}", "item_code": fg_code, "qty": 1,
        "lines": [{"item_code": rm_code, "qty": 1, "percentage": 100.0}],
    }, headers=auth_headers)
    assert r.status_code == 200, r.text
    return r.json()


def test_ids_item_ids_and_search_select_just_those_boms(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    items = {k: client.post("/api/items", json={"code": f"LF-{k}-{tag}", "name": f"Lookup {k} {tag}", "uom": "pcs"},
                            headers=auth_headers).json() for k in ("A", "B", "RM")}
    a1 = _bom(client, auth_headers, tag, "1", items["A"]["code"], items["RM"]["code"])
    a2 = _bom(client, auth_headers, tag, "2", items["A"]["code"], items["RM"]["code"])
    b1 = _bom(client, auth_headers, tag, "3", items["B"]["code"], items["RM"]["code"])

    def codes(path, **params):
        res = client.get(path, params=params, headers=auth_headers)
        assert res.status_code == 200, res.text
        return sorted(b["code"] for b in res.json())

    for path in ("/api/boms", "/api/boms/lookup"):
        # ids and item_ids select together; a bad id is skipped, not a 422.
        assert codes(path, ids=f"{b1['id']},nope", item_ids=items["A"]["id"]) == sorted([a1["code"], a2["code"], b1["code"]])
        assert codes(path, ids=b1["id"]) == [b1["code"]]
        # An empty selector selects nothing — never the whole table.
        assert codes(path, ids="") == []

    # search: BOM code, or produced item code/name; narrows an item scope.
    assert codes("/api/boms", search=f"BOM-LF-{tag}3") == [b1["code"]]
    assert codes("/api/boms", search=f"Lookup A {tag}") == sorted([a1["code"], a2["code"]])
    assert codes("/api/boms", search=f"BOM-LF-{tag}", item_ids=items["B"]["id"]) == [b1["code"]]
    assert len(client.get("/api/boms", params={"search": f"BOM-LF-{tag}", "limit": 2}, headers=auth_headers).json()) == 2
    # Full rows carry their lines; the slim lookup doesn't.
    full = client.get("/api/boms", params={"ids": a1["id"]}, headers=auth_headers).json()[0]
    assert full["lines"][0]["item_id"] == items["RM"]["id"]
    assert "lines" not in client.get("/api/boms/lookup", params={"ids": a1["id"]}, headers=auth_headers).json()[0]
