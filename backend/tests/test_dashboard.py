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


def test_kpi_history_is_gated_the_same_way_as_kpis(user_factory, client):
    _, headers = user_factory(["sample_request.view"], "history-reader")

    res = client.get("/api/dashboard/kpis/history?days=7", headers=headers)
    assert res.status_code == 200, res.text
    assert "low_stock" not in res.json(), "history must not reopen what /kpis closes"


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


def test_floor_groups_machines_under_their_type_and_gates_by_role(client, auth_headers, user_factory, async_db_session):
    """A machine under an optional GROUP still lands in its TYPE's room."""
    import uuid
    from app.models.routing import WorkCenter
    tag = uuid.uuid4().hex[:6].upper()
    t = WorkCenter(id=uuid.uuid4(), code=f"FT-{tag}", name="Floor Type", center_type="WEAVING", node_type="TYPE")
    g = WorkCenter(id=uuid.uuid4(), code=f"FG-{tag}", name="Floor Group", center_type="WEAVING", node_type="GROUP", parent_id=t.id)
    m1 = WorkCenter(code=f"FM1-{tag}", name="M1", center_type="WEAVING", node_type="MACHINE", parent_id=g.id)
    m2 = WorkCenter(code=f"FM2-{tag}", name="M2", center_type="WEAVING", node_type="MACHINE", parent_id=t.id)

    async def _seed():
        async_db_session.add(t); await async_db_session.flush()
        async_db_session.add(g); await async_db_session.flush()
        async_db_session.add_all([m1, m2]); await async_db_session.flush()
    client.portal.call(_seed)

    body = client.get("/api/dashboard/floor", headers=auth_headers).json()
    room = next(r for r in body["types"] if r["id"] == str(t.id))
    assert sorted(m["code"] for m in room["machines"]) == [f"FM1-{tag}", f"FM2-{tag}"]
    assert not any(m["running"] for m in room["machines"])
    assert all(r["code"] != f"FG-{tag}" for r in body["types"]), "a GROUP is not a room"

    _, headers = user_factory(["sample_request.view"], "floor-reader")
    restricted = client.get("/api/dashboard/floor", headers=headers).json()
    assert restricted == {"types": [], "stores": []}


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
    assert {"from": str(a.id), "to": str(b.id), "weight": 1} in body["links"]
    st = next(s for s in body["stations"] if s["id"] == str(a.id))
    assert [m["code"] for m in st["machines"]] == [f"FAM-{tag}"] and "counts" in st

    _, headers = user_factory(["sample_request.view"], "flow-reader")
    restricted = client.get("/api/dashboard/flow", headers=headers).json()
    assert restricted == {"stations": [], "links": [], "orders": None, "dispatch": None}
