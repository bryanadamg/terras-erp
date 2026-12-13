"""Lab dip list search reaches past the request header: dip colours, items and variant codes."""
import uuid


def test_lab_dip_search_matches_colour_item_and_variant(client, auth_headers):
    sfx = uuid.uuid4().hex[:6].upper()
    items = [client.post("/api/items", json={"code": f"LDS{i}-{sfx}", "name": f"Lds {i}", "uom": "KG"},
                         headers=auth_headers).json()["id"] for i in range(2)]
    req = client.post("/api/lab-dips", json={"kind": "FG", "items": [
        {"item_id": items[0], "order": 0, "dips": [{"color_name": f"NAVY-{sfx}"}]},
        {"item_id": items[1], "order": 1},
    ]}, headers=auth_headers)
    assert req.status_code == 200, req.text
    code = req.json()["code"]
    seq = code.rsplit("-", 1)[-1]

    def hits(term):
        r = client.get("/api/lab-dips", params={"search": term}, headers=auth_headers)
        assert r.status_code == 200, r.text
        return [x["code"] for x in r.json()["items"]]

    assert code in hits(f"navy-{sfx}")        # dip colour name
    assert code in hits(f"LDS1-{sfx}")        # second item's code
    assert code in hits(f"{seq}-B")           # derived variant code of the second item
    assert code not in hits(f"{seq}-C")       # no third variant


def test_open_link_finds_its_page_under_the_views_default_sort(client, auth_headers):
    """The view always sends sort_by=updated&sort_dir=desc — the server's own default
    order — so a ?open= deep link must still report the page holding the request."""
    sfx = uuid.uuid4().hex[:6].upper()
    item = client.post("/api/items", json={"code": f"LDF-{sfx}", "name": "Ldf", "uom": "KG"}, headers=auth_headers).json()["id"]
    ids = [client.post("/api/lab-dips", json={"kind": "FG", "items": [{"item_id": item, "order": 0}]},
                       headers=auth_headers).json()["id"] for _ in range(3)]
    oldest = ids[0]   # last-touched first, so the first one made sits furthest down
    res = client.get("/api/lab-dips", params={
        "kind": "FG", "size": 1, "page": 1, "focus_id": oldest,
        "sort_by": "updated", "sort_dir": "desc",
    }, headers=auth_headers)
    assert res.status_code == 200, res.text
    assert (res.json().get("focus_page") or 1) > 1


def test_lab_dip_search_finds_customer_name(client, auth_headers, async_db_session):
    from app.models.partner import Partner
    sfx = uuid.uuid4().hex[:8]

    async def _seed():
        cust = Partner(name=f"PT Celup {sfx}", type="CUSTOMER")
        async_db_session.add(cust)
        await async_db_session.flush()
        return str(cust.id)

    cust_id = client.portal.call(_seed)
    item = client.post("/api/items", json={"code": f"LDC-{sfx}", "name": "Ldc", "uom": "KG"}, headers=auth_headers).json()["id"]
    req = client.post("/api/lab-dips", json={"kind": "FG", "customer_id": cust_id,
                                             "items": [{"item_id": item, "order": 0}]}, headers=auth_headers)
    assert req.status_code == 200, req.text
    res = client.get("/api/lab-dips", params={"search": f"celup {sfx}"}, headers=auth_headers)
    assert res.status_code == 200, res.text
    assert [x["code"] for x in res.json()["items"]] == [req.json()["code"]]
