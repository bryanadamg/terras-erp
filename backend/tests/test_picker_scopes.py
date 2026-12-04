"""Server-side picker scopes: `chemicals=true` on /items (the dye recipe line picker)
and `ids` on /colors (resolving a picked shade that is off the search page)."""
import uuid


def _category(client, auth_headers, name, parent_id=None):
    for c in client.get("/api/categories", headers=auth_headers).json():
        if c["name"] == name and c.get("parent_id") == parent_id:
            return c["id"]
    r = client.post("/api/categories", json={"name": name, "parent_id": parent_id}, headers=auth_headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def test_chemicals_scope_is_chemical_and_dye_subtrees(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    chem = _category(client, auth_headers, "Chemical")
    sub = _category(client, auth_headers, f"Auxiliaries {tag}", chem)
    dye = _category(client, auth_headers, "Dye")
    raw = _category(client, auth_headers, "Raw Material")
    for code, cat in (("C", sub), ("D", dye), ("R", raw)):
        r = client.post("/api/items", json={"code": f"CS-{code}-{tag}", "name": f"Scope {tag}", "uom": "kg", "category_id": cat},
                        headers=auth_headers)
        assert r.status_code == 200, r.text
    res = client.get("/api/items", params={"chemicals": "true", "search": f"Scope {tag}", "limit": 30}, headers=auth_headers)
    assert sorted(i["code"] for i in res.json()["items"]) == [f"CS-C-{tag}", f"CS-D-{tag}"]


def test_colors_ids_filter_resolves_a_picked_colour(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    a = client.post("/api/colors", json={"code": f"CID-{tag}A", "name": "A"}, headers=auth_headers).json()
    client.post("/api/colors", json={"code": f"CID-{tag}B", "name": "B"}, headers=auth_headers)
    res = client.get("/api/colors", params={"ids": f"{a['id']},bad", "size": 5}, headers=auth_headers)
    assert [c["code"] for c in res.json()["items"]] == [f"CID-{tag}A"]
