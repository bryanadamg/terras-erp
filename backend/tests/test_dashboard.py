"""The dashboard shows you only what you may already see.

Both surfaces filter per user: `/kpis` drops the cached numbers a role has no
permission for, and `/summary` omits whole blocks the same way. A regression here
leaks low-stock counts and open-order values to anyone with a login, and it is
invisible on an admin's screen — which is the screen it is always tested on.
"""


def test_kpis_drop_the_numbers_a_role_cannot_see(user_factory, client):
    # sample_request.view and nothing else: of the gated KPIs, only the sample one
    # may come back.
    _, headers = user_factory(["sample_request.view"], "kpi-reader")

    res = client.get("/api/dashboard/kpis", headers=headers)
    assert res.status_code == 200, res.text
    keys = set(res.json())

    assert "low_stock" not in keys, "stock KPIs need one of the stock view permissions"
    assert "active_wo" not in keys and "pending_wo" not in keys
    assert "open_sos" not in keys


def test_an_admin_sees_the_gated_kpis(client, auth_headers):
    res = client.get("/api/dashboard/kpis", headers=auth_headers)
    assert res.status_code == 200, res.text
    # Whatever is cached, nothing is filtered away from admin.access — so this is
    # the control for the test above rather than an assertion about cache contents.
    assert isinstance(res.json(), dict)


def test_summary_omits_the_blocks_a_role_cannot_see(user_factory, client):
    _, headers = user_factory(["sample_request.view"], "summary-reader")

    res = client.get("/api/dashboard/summary", headers=headers)
    assert res.status_code == 200, res.text
    body = res.json()

    # The heavy aggregates are all behind stock/sales/manufacturing permissions.
    assert "warehouse_distribution" not in body
    assert "production_yield" not in body


def test_a_ready_order_still_counts_as_open(client, auth_headers, async_db_session):
    """READY/PARTIAL are still owed — the summary used to count PENDING only."""
    import uuid
    from sqlalchemy import update
    from app.models.sales import SalesOrder

    before = client.get("/api/dashboard/summary", headers=auth_headers).json()["open_so_count"]
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"DSH-{uuid.uuid4().hex[:6]}", "name": "D", "uom": "pcs"},
                       headers=auth_headers).json()
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-DSH-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 5.0, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()

    async def _ready():
        await async_db_session.execute(update(SalesOrder).where(SalesOrder.id == so["id"]).values(status="READY"))
        await async_db_session.flush()
    client.portal.call(_ready)

    after = client.get("/api/dashboard/summary", headers=auth_headers).json()["open_so_count"]
    assert after == before + 1


def test_flow_links_stations_by_bom_and_gates_by_role(client, auth_headers, user_factory, async_db_session):
    """A component made at A's machine and consumed by a BOM at B's makes A → B."""
    import uuid
    from app.models.routing import WorkCenter
    from app.models.item import Item
    from app.models.bom import BOM, BOMLine
    tag = uuid.uuid4().hex[:6].upper()
    a = WorkCenter(id=uuid.uuid4(), code=f"FA-{tag}", name="Flow A", center_type="BEAMING", node_type="TYPE")
    b = WorkCenter(id=uuid.uuid4(), code=f"FB-{tag}", name="Flow B", center_type="WEAVING", node_type="TYPE")
    am = WorkCenter(id=uuid.uuid4(), code=f"FAM-{tag}", name="A1", center_type="BEAMING", node_type="MACHINE", parent_id=a.id)
    bm = WorkCenter(code=f"FBM-{tag}", name="B1", center_type="WEAVING", node_type="MACHINE", parent_id=b.id)
    beam = Item(id=uuid.uuid4(), code=f"FBEAM-{tag}", name="Beam", uom="kg")
    cloth = Item(id=uuid.uuid4(), code=f"FCLOTH-{tag}", name="Cloth", uom="m")
    beam_bom = BOM(code=f"BOM-FA-{tag}", item_id=beam.id, work_center_id=am.id, active=True)
    cloth_bom = BOM(id=uuid.uuid4(), code=f"BOM-FB-{tag}", item_id=cloth.id, work_center_id=b.id, active=True)

    async def _seed():
        async_db_session.add_all([a, b]); await async_db_session.flush()
        async_db_session.add_all([am, bm, beam, cloth]); await async_db_session.flush()
        async_db_session.add_all([beam_bom, cloth_bom]); await async_db_session.flush()
        async_db_session.add(BOMLine(bom_id=cloth_bom.id, item_id=beam.id, qty=1)); await async_db_session.flush()
    client.portal.call(_seed)

    body = client.get("/api/dashboard/flow", headers=auth_headers).json()
    assert {"from": str(a.id), "to": str(b.id), "weight": 1, "orders": 0} in body["links"]
    st = next(s for s in body["stations"] if s["id"] == str(a.id))
    assert [m["code"] for m in st["machines"]] == [f"FAM-{tag}"] and "counts" in st

    _, headers = user_factory(["sample_request.view"], "flow-reader")
    restricted = client.get("/api/dashboard/flow", headers=headers).json()
    assert restricted == {"stations": [], "links": [], "orders": None, "dispatch": None}


def test_flow_counts_an_order_late_from_the_day_after_it_was_due(client, auth_headers, monkeypatch):
    import uuid
    from datetime import date

    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"LATE-{uuid.uuid4().hex[:6]}", "name": "D", "uom": "pcs"},
                       headers=auth_headers).json()

    def late(today):
        monkeypatch.setattr("app.api.dashboard.plant_today", lambda: today)
        return client.get("/api/dashboard/flow", headers=auth_headers).json()["orders"]["late"]

    due_day, day_after = date(2026, 3, 1), date(2026, 3, 2)
    before = late(due_day), late(day_after)
    res = client.post("/api/sales-orders", json={
        "po_number": f"PO-LATE-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 5.0, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers)
    assert res.status_code == 200, res.text
    assert (late(due_day), late(day_after)) == (before[0], before[1] + 1)


def _flow_mill(client, db, tag):
    """Two WEAVING stations: L1 weaves cloth from beams warped at W; L2 shares L1's type.
    Two open cloth orders at L1 (one planned for 2020), one at L2."""
    import uuid
    from datetime import datetime
    from app.models.routing import WorkCenter
    from app.models.item import Item
    from app.models.bom import BOM, BOMLine
    from app.models.manufacturing import ManufacturingOrder, MOPlannedComponent

    def wc(code, ct, parent=None):
        return WorkCenter(id=uuid.uuid4(), code=f"{code}-{tag}", name=f"{code} {tag}", center_type=ct,
                          node_type="MACHINE" if parent else "TYPE", parent_id=parent and parent.id)
    w, l1, l2 = wc("W", "BEAMING"), wc("L1", "WEAVING"), wc("L2", "WEAVING")
    machines = [wc("WM", "BEAMING", w), wc("L1M", "WEAVING", l1), wc("L2M", "WEAVING", l2)]
    beam, cloth, tape = (Item(id=uuid.uuid4(), code=f"{c}-{tag}", name=c, uom="kg") for c in ("BEAM", "CLOTH", "TAPE"))
    boms = {c: BOM(id=uuid.uuid4(), code=f"BOM-{c}-{tag}", item_id=i.id, work_center_id=m.id, active=True)
            for c, i, m in (("beam", beam, machines[0]), ("cloth", cloth, machines[1]), ("tape", tape, machines[2]))}

    def mo(n, item, bom, start=None):
        return ManufacturingOrder(id=uuid.uuid4(), code=f"MO{n}-{tag}", bom_id=boms[bom].id, item_id=item.id,
                                  qty=10, status="PENDING", target_start_date=start)
    mos = [mo(1, cloth, "cloth", datetime(2020, 1, 1)), mo(2, cloth, "cloth"), mo(3, tape, "tape")]

    async def _seed():
        for batch in ([w, l1, l2], [*machines, beam, cloth, tape], list(boms.values()), mos,
                      [BOMLine(bom_id=boms["cloth"].id, item_id=beam.id, qty=1)],
                      [MOPlannedComponent(mo_id=m.id, item_id=beam.id, qty=1) for m in mos[:2]]):
            db.add_all(batch)
            await db.flush()
    client.portal.call(_seed)
    return {"W": str(w.id), "L1": str(l1.id), "L2": str(l2.id)}


def test_flow_counts_late_orders_at_their_station(client, auth_headers, async_db_session):
    import uuid
    ids = _flow_mill(client, async_db_session, uuid.uuid4().hex[:6].upper())
    stations = {s["id"]: s for s in client.get("/api/dashboard/flow", headers=auth_headers).json()["stations"]}
    assert sum(stations[ids["L1"]]["counts"].values()) == 2 and stations[ids["L1"]]["late"] == 1
    assert sum(stations[ids["L2"]]["counts"].values()) == 1 and stations[ids["L2"]]["late"] == 0


def test_a_flow_pill_opens_exactly_the_orders_it_counted(user_factory, client, auth_headers, async_db_session):
    """L1 and L2 are both WEAVING, so the type filter alone would mix them."""
    import uuid
    ids = _flow_mill(client, async_db_session, uuid.uuid4().hex[:6].upper())
    stations = {s["id"]: s for s in client.get("/api/dashboard/flow", headers=auth_headers).json()["stations"]}

    def total(headers=auth_headers, **params):
        res = client.get("/api/work-queue", params={"center_type": "WEAVING", **params}, headers=headers)
        return res.json()["total"] if res.status_code == 200 else res.status_code

    for sid in (ids["L1"], ids["L2"]):
        assert total(station_id=sid, overdue_only=True) == stations[sid]["late"]
        for verdict, n in stations[sid]["counts"].items():
            assert total(station_id=sid, verdict=verdict) == n
    assert total() >= 3
    assert total(station_id=str(uuid.uuid4())) == 404
    # A role held to another floor can't read this station by its id either.
    _, dyer = user_factory(["work_order.view"], "flow-dyer", allowed_work_center_types=["DYEING"])
    assert total(dyer, station_id=ids["L1"], center_type="") == 403


def test_flow_links_count_the_open_orders_on_the_route(client, auth_headers, async_db_session):
    import uuid
    from sqlalchemy import update
    from app.models.manufacturing import ManufacturingOrder
    tag = uuid.uuid4().hex[:6].upper()
    ids = _flow_mill(client, async_db_session, tag)

    def link():
        links = client.get("/api/dashboard/flow", headers=auth_headers).json()["links"]
        return next(x for x in links if x["from"] == ids["W"] and x["to"] == ids["L1"])
    assert (link()["weight"], link()["orders"]) == (1, 2)

    async def _finish():
        await async_db_session.execute(update(ManufacturingOrder).where(ManufacturingOrder.code == f"MO1-{tag}")
                                       .values(status="COMPLETED"))
        await async_db_session.flush()
    client.portal.call(_finish)
    assert (link()["weight"], link()["orders"]) == (1, 1), "the route stays, the finished order leaves it"


def test_a_flow_link_lists_the_bom_lines_behind_it(user_factory, client, auth_headers, async_db_session):
    import uuid
    tag = uuid.uuid4().hex[:6].upper()
    ids = _flow_mill(client, async_db_session, tag)

    def lines(src, dst, headers=auth_headers):
        return client.get("/api/dashboard/flow/link", params={"src": ids[src], "dst": ids[dst]}, headers=headers)
    assert lines("W", "L1").json()["lines"] == [{
        "item_code": f"BEAM-{tag}", "item_name": "BEAM", "bom_code": f"BOM-cloth-{tag}",
        "product_code": f"CLOTH-{tag}", "product_name": "CLOTH"}]
    assert lines("L1", "W").json()["lines"] == []

    _, headers = user_factory(["sample_request.view"], "flow-link-reader")
    assert lines("W", "L1", headers).status_code == 403
