"""Recipe lookups for pickers: a lean summary view, an id filter to resolve a picked
value's label, and the full recipe by id for the Kartu Celup print."""
import uuid


def _recipe(client, auth_headers, tag, suffix):
    chem = client.post("/api/items", json={"code": f"RL-CHEM-{tag}{suffix}", "name": "Levelling", "uom": "kg"},
                       headers=auth_headers).json()
    color = client.post("/api/colors", json={"code": f"RL-{tag}{suffix}", "name": f"Shade {suffix}"},
                        headers=auth_headers).json()
    r = client.post("/api/dye-recipes", json={
        "code": f"DR-RL-{tag}{suffix}", "name": f"Recipe {tag}{suffix}", "color_id": color["id"],
        "lines": [{"item_id": chem["id"], "qty_per_liter": 2.0, "qty_per_100kg": None, "sort_order": 1}],
    }, headers=auth_headers)
    assert r.status_code == 200, r.text
    return r.json()


def test_summary_view_carries_only_picker_fields(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    a = _recipe(client, auth_headers, tag, "A")
    res = client.get(f"/api/dye-recipes?view=summary&search=DR-RL-{tag}A&size=20", headers=auth_headers)
    assert res.status_code == 200
    body = res.json()
    assert body["total"] == 1
    assert body["items"] == [{"id": a["id"], "code": f"DR-RL-{tag}A", "name": f"Recipe {tag}A",
                              "color_id": a["color_id"], "color_code": f"RL-{tag}A", "is_active": True}]


def test_ids_filter_resolves_just_the_asked_recipes(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    a, b = _recipe(client, auth_headers, tag, "A"), _recipe(client, auth_headers, tag, "B")
    _recipe(client, auth_headers, tag, "C")
    res = client.get(f"/api/dye-recipes?view=summary&size=0&ids={a['id']},{b['id']},not-a-uuid", headers=auth_headers)
    assert sorted(r["code"] for r in res.json()["items"]) == [f"DR-RL-{tag}A", f"DR-RL-{tag}B"]


def test_get_one_recipe_returns_it_whole(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    a = _recipe(client, auth_headers, tag, "A")
    res = client.get(f"/api/dye-recipes/{a['id']}", headers=auth_headers)
    assert res.status_code == 200
    assert res.json()["code"] == f"DR-RL-{tag}A" and len(res.json()["lines"]) == 1
    assert client.get(f"/api/dye-recipes/{uuid.uuid4()}", headers=auth_headers).status_code == 404


def test_recipe_and_its_dyeing_orders_carry_the_colours_lab_for_the_kartu_celup(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    tag = uuid.uuid4().hex[:6].upper()
    a = _recipe(client, auth_headers, tag, "A")
    url = f"/api/dye-recipes/{a['id']}"
    assert client.get(url, headers=auth_headers).json()["color_lab"] is None
    r = client.put(f"/api/colors/{a['color_id']}", headers=auth_headers, json={
        "l_star": 52.3, "a_star": 0, "b_star": -10.4, "lab_illuminant": "D65/10"})
    assert r.status_code == 200, r.text
    lab = {"l": 52.3, "a": 0, "b": -10.4, "illuminant": "D65/10"}
    assert client.get(url, headers=auth_headers).json()["color_lab"] == lab

    mo_id, wo_id, _ = _setup_dyeing_wo(client, auth_headers, async_db_session)

    async def _colour():
        (await async_db_session.get(ManufacturingOrder, uuid.UUID(mo_id))).color_id = uuid.UUID(a["color_id"])
        await async_db_session.commit()
        async_db_session.expire_all()

    client.portal.call(_colour)
    rows = client.get("/api/work-orders", params={"center_type": "DYEING", "size": 200}, headers=auth_headers).json()["items"]
    assert next(w for w in rows if w["id"] == wo_id)["color_lab"] == lab
