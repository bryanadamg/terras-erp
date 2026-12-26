"""A printed article is ordered in a colour, but the colour is dyed one level down.

Printing BOM (no dyeing) -> base finished good (dyed) -> greige. The colour code on the
order has to reach the base's manufacturing order, or its dyeing step has no recipe.
"""
import uuid

import pytest


@pytest.fixture
def printed(client, auth_headers, async_db_session):
    from sqlalchemy import select
    from app.models.attribute import Attribute, AttributeValue
    from app.models.color import Color
    from app.models.routing import WorkCenter

    tag = uuid.uuid4().hex[:6]
    out = {"tag": tag}
    client.post("/api/uoms", json={"name": "yd"}, headers=auth_headers)
    for code in ("RT", "BASE", "GRG", "YARN"):
        r = client.post("/api/items", json={"code": f"{code}-{tag}", "name": f"{code} {tag}", "uom": "yd"}, headers=auth_headers)
        assert r.status_code == 200, r.text
        out[code] = r.json()["id"]

    async def seed():
        attr = (await async_db_session.execute(select(Attribute).filter(Attribute.system_role == "color"))).scalars().first()
        if attr is None:
            attr = Attribute(name=f"Colors {tag}", system_role="color")
            async_db_session.add(attr)
            await async_db_session.flush()
        army = AttributeValue(attribute_id=attr.id, value=f"ARMY {tag}")
        a, b = Color(code=f"PA-{tag}", name="Army"), Color(code=f"PB-{tag}", name="Navy")
        wcs = {k: WorkCenter(code=f"{k}-{tag}", name=k, center_type=k) for k in ("PRINTING", "DYEING", "WEAVING")}
        async_db_session.add_all([army, a, b, *wcs.values()])
        await async_db_session.flush()
        out.update(army=str(army.id), a=str(a.id), b=str(b.id), wc={k: str(w.id) for k, w in wcs.items()})
        await async_db_session.commit()

    client.portal.call(seed)
    for item, comp, wc in (("RT", "BASE", "PRINTING"), ("BASE", "GRG", "DYEING"), ("GRG", "YARN", "WEAVING")):
        r = client.post("/api/boms", json={
            "code": f"BOM-{item}-{tag}", "item_code": f"{item}-{tag}", "qty": 1, "work_center_id": out["wc"][wc],
            "lines": [{"item_code": f"{comp}-{tag}", "qty": 1, "percentage": 100.0}],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        out[f"bom_{item}"] = r.json()["id"]
    return out


def _entry(p, colour, qty, **kw):
    return {"bom_id": p["bom_RT"], "total_qty": qty, "color_id": p[colour], "attribute_value_ids": [p["army"]], **kw}


def _run(client, auth_headers, code, entries, **kw):
    r = client.post("/api/production-runs", json={"code": code, "bom_entries": entries, **kw}, headers=auth_headers)
    assert r.status_code == 200, r.text
    return r.json()["manufacturing_orders"]


def test_each_colour_dyes_its_own_base_and_shares_the_greige(client, auth_headers, printed):
    p = printed
    entries = [_entry(p, "a", 100.0), _entry(p, "b", 40.0)]

    plan = client.post("/api/production-runs/preview", json={"bom_entries": entries}, headers=auth_headers)
    assert plan.status_code == 200, plan.text
    rows = [(n["item_code"], float(n["net_qty"]), {c["label"] for c in n["chips"]}) for n in plan.json() if not n["is_root"]]
    assert (f"BASE-{p['tag']}", 100.0, {f"PA-{p['tag']}", f"ARMY {p['tag']}"}) in rows
    assert (f"BASE-{p['tag']}", 40.0, {f"PB-{p['tag']}", f"ARMY {p['tag']}"}) in rows
    assert (f"GRG-{p['tag']}", 140.0, set()) in rows

    mos = _run(client, auth_headers, f"PR-A-{p['tag']}", entries)
    bases = {m["color_id"]: m for m in mos if m["item_id"] == p["BASE"]}
    assert {c: float(m["qty"]) for c, m in bases.items()} == {p["a"]: 100.0, p["b"]: 40.0}
    assert all(m["attribute_value_ids"] == [p["army"]] for m in bases.values())
    greige = [m for m in mos if m["item_id"] == p["GRG"]]
    assert [(float(m["qty"]), m["color_id"]) for m in greige] == [(140.0, None)]

    # That base is spoken for by the run it was cut for, so the next run dyes its own.
    again = _run(client, auth_headers, f"PR-B-{p['tag']}", [_entry(p, "a", 30.0, force_create=True)])
    assert [float(m["qty"]) for m in again if m["item_id"] == p["BASE"]] == [30.0]


def test_a_directly_dyed_article_keeps_its_colour_to_itself(client, auth_headers, printed):
    p = printed
    mos = _run(client, auth_headers, f"PR-D-{p['tag']}", [
        {"bom_id": p["bom_BASE"], "total_qty": 10.0, "color_id": p["a"], "attribute_value_ids": [p["army"]]}])
    assert {(m["item_id"], m["color_id"]) for m in mos} == {(p["BASE"], p["a"]), (p["GRG"], None)}


def test_recolouring_the_order_line_recolours_its_base_until_dyeing(client, auth_headers, async_db_session, printed):
    from app.models.work_order import WorkOrder
    p = printed
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-{p['tag']}", "customer_name": "Acme", "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": p["RT"], "qty": 50, "color_id": p["a"], "attribute_value_ids": [p["army"]], "bom_id": p["bom_RT"]}],
    }, headers=auth_headers).json()
    mos = _run(client, auth_headers, f"PR-S-{p['tag']}", [_entry(p, "a", 50.0)], sales_order_id=so["id"])
    base = next(m for m in mos if m["item_id"] == p["BASE"])

    def recolour(colour):
        line = client.get(f"/api/sales-orders/{so['id']}", headers=auth_headers).json()["lines"][0]
        return client.put(f"/api/sales-orders/{so['id']}", json={
            "po_number": so["po_number"], "customer_name": "Acme",
            "lines": [{"id": line["id"], "item_id": p["RT"], "qty": 50, "color_id": p[colour],
                       "attribute_value_ids": [p["army"]], "bom_id": p["bom_RT"]}],
        }, headers=auth_headers)

    r = recolour("b")
    assert r.status_code == 200, r.text
    runs = client.get(f"/api/manufacturing-orders/{base['id']}", headers=auth_headers)
    assert runs.status_code == 200, runs.text
    assert runs.json()["color_id"] == p["b"]

    async def dye():
        async_db_session.add(WorkOrder(
            manufacturing_order_id=base["id"], name="Dye", work_center_id=p["wc"]["DYEING"], status="IN_PROGRESS"))
        await async_db_session.commit()
    client.portal.call(dye)
    r = recolour("a")
    assert r.status_code == 400 and "dyeing has started" in r.text


def test_every_readout_sees_the_coloured_base_as_what_the_printed_order_needs(
        client, auth_headers, async_db_session, printed):
    """The base's own order must cover the printed order's demand on each screen that nets
    components; keyed without the shade, all of them called it short while it was being made."""
    from app.api.stock import _compute_booking_rows
    from app.models.stock_balance import StockBalance
    from app.models.location import Location
    p = printed
    r = client.post("/api/production-runs", json={
        "code": f"PR-R-{p['tag']}", "bom_entries": [_entry(p, "a", 100.0), _entry(p, "b", 40.0)]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    pr = r.json()

    mats = client.get(f"/api/production-runs/{pr['id']}/material-requirements", headers=auth_headers).json()
    base = {m["color_code"]: m for m in mats if m["item_id"] == p["BASE"]}
    assert {c: (m["total_required"], m["qty_incoming"], m["shortfall"], m["status"]) for c, m in base.items()} == {
        f"PA-{p['tag']}": (100.0, 100.0, 0.0, "NO_WO"), f"PB-{p['tag']}": (40.0, 40.0, 0.0, "NO_WO")}
    status = client.post("/api/production-runs/material-status", json={"pr_ids": [pr["id"]]}, headers=auth_headers).json()
    assert status[0]["shortfall_count"] == 1  # the yarn alone: nothing makes or stocks it

    async def booking():
        rows = [x for x in await _compute_booking_rows(async_db_session) if str(x.item_id) == p["BASE"]]
        assert {x.color_code: x.qty_net_free for x in rows} == {f"PA-{p['tag']}": 0.0, f"PB-{p['tag']}": 0.0}
        # Navy base arrives on the shelf: it serves the navy order, never the army one.
        loc = Location(code=f"L-{p['tag']}", name="Shelf")
        async_db_session.add(loc)
        await async_db_session.flush()
        async_db_session.add(StockBalance(item_id=p["BASE"], location_id=loc.id, batch_key="", qty=140,
                                          variant_key=f"{p['army']},c:{p['b']}"))
        await async_db_session.commit()
    client.portal.call(booking)

    queue = client.get("/api/work-queue", params={"search": f"PR-R-{p['tag']}"}, headers=auth_headers)
    assert queue.status_code == 200, queue.text
    got = {q["mo_code"]: m["allocated_qty"] for q in queue.json()["items"] for m in q["materials"] if m["item_id"] == p["BASE"]}
    roots = {m["color_id"]: m["code"] for m in pr["manufacturing_orders"] if m["item_id"] == p["RT"]}
    assert got == {roots[p["a"]]: 0.0, roots[p["b"]]: 40.0}


def test_setting_a_printed_orders_colour_by_hand_moves_its_base(client, auth_headers, printed):
    p = printed
    mos = _run(client, auth_headers, f"PR-H-{p['tag']}", [_entry(p, "a", 20.0)])
    root = next(m for m in mos if m["item_id"] == p["RT"])
    base = next(m for m in mos if m["item_id"] == p["BASE"])
    r = client.patch(f"/api/manufacturing-orders/{root['id']}/color", json={"color_id": p["b"]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert client.get(f"/api/manufacturing-orders/{base['id']}", headers=auth_headers).json()["color_id"] == p["b"]
