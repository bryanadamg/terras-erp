import pytest

def test_sales_order_crud(client, auth_headers):
    # Setup: Create an item
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    item = client.post("/api/items", json={
        "code": "SO-ITEM", "name": "SO Item", "uom": "pcs", "category": "Product"
    }, headers=auth_headers).json()

    # 1. Create Sales Order (Customer PO)
    so_payload = {
        "po_number": "PO-12345",
        "customer_name": "Acme Corp",
        "order_date": "2026-02-04T00:00:00",
        "lines": [
            {
                "item_id": item["id"],
                "qty": 50.0,
                "due_date": "2026-03-01T00:00:00",
                "attribute_value_ids": []
            }
        ]
    }
    res = client.post("/api/sales-orders", json=so_payload, headers=auth_headers)
    assert res.status_code == 200
    so = res.json()
    assert so["po_number"] == "PO-12345"
    assert len(so["lines"]) == 1

    # 2. Get List
    res_list = client.get("/api/sales-orders", headers=auth_headers)
    # Paginated envelope, not a bare list — iterating the response dict yields its
    # key strings, so `o["id"]` raised TypeError.
    orders = res_list.json()["items"]
    assert any(o["id"] == so["id"] for o in orders)

    # 3. Delete
    del_res = client.delete(f"/api/sales-orders/{so['id']}", headers=auth_headers)
    assert del_res.status_code == 200


def test_derived_statuses_cannot_be_forced(client, auth_headers):
    """Only DELIVERED/CANCELLED are set by hand; asking for any other status re-derives it."""
    import uuid
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"SOST-{uuid.uuid4().hex[:6]}", "name": "S", "uom": "pcs"},
                       headers=auth_headers).json()
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-ST-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 5.0, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()
    url = f"/api/sales-orders/{so['id']}/status"

    # Nothing packed or dispatched: SENT would skip the shipment's goods issue.
    r = client.put(f"{url}?status=SENT", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "PENDING"

    # Cancelling says why.
    assert client.put(f"{url}?status=CANCELLED", headers=auth_headers).status_code == 400
    assert client.put(f"{url}?status=CANCELLED&reason=customer+cancelled", headers=auth_headers).json()["status"] == "CANCELLED"
    # Re-deriving is how a cancelled order reopens.
    assert client.put(f"{url}?status=PENDING", headers=auth_headers).json()["status"] == "PENDING"


def test_closing_needs_sent_or_a_reasoned_short_close(client, auth_headers, async_db_session):
    """DELIVERED is reachable from SENT, or from PARTIAL with a reason — never earlier."""
    import uuid
    from sqlalchemy import update
    from app.models.sales import SalesOrder

    item = client.post("/api/items", json={"code": f"SOCL-{uuid.uuid4().hex[:6]}", "name": "C", "uom": "pcs"},
                       headers=auth_headers).json()
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-CL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 5.0, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()
    url = f"/api/sales-orders/{so['id']}/status?status=DELIVERED"

    r = client.put(url, headers=auth_headers)
    assert r.status_code == 400, r.text

    async def force_partial():
        await async_db_session.execute(
            update(SalesOrder).where(SalesOrder.id == uuid.UUID(so["id"])).values(status="PARTIAL"))
        await async_db_session.flush()
    client.portal.call(force_partial)

    assert client.put(url, headers=auth_headers).status_code == 400
    assert client.put(f"{url}&reason=%20", headers=auth_headers).status_code == 400
    r = client.put(f"{url}&reason=customer%20cancelled%20remainder", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "DELIVERED"


def test_cancel_an_order_that_already_has_a_production_run_and_mo(user_factory, client, auth_headers, async_db_session):
    """A customer cancel after the PR/MOs exist: the order cancels (with a reason, on
    the close authority) and its MO is left as it is."""
    import uuid as _uuid
    from app.models.manufacturing import ManufacturingOrder
    from app.models.production_run import ProductionRun
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    mo_id, _wo, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)
    item = client.post("/api/items", json={"code": f"SOC-{_uuid.uuid4().hex[:6]}", "name": "S", "uom": "kg"},
                       headers=auth_headers).json()
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-CX-{_uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 5.0, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()

    async def _link():
        pr = ProductionRun(code=f"PR-CX-{_uuid.uuid4().hex[:6]}", sales_order_id=_uuid.UUID(so["id"]))
        async_db_session.add(pr)
        await async_db_session.flush()
        mo = await async_db_session.get(ManufacturingOrder, _uuid.UUID(mo_id))
        mo.sales_order_id, mo.production_run_id = pr.sales_order_id, pr.id
        await async_db_session.flush()
    client.portal.call(_link)

    url = f"/api/sales-orders/{so['id']}/status?status=CANCELLED&reason=customer+cancelled"
    _, editor = user_factory(["sales_order.edit"], "so-editor")
    assert client.put(url, headers=editor).status_code == 403

    res = client.put(url, headers=auth_headers)
    assert res.status_code == 200, res.text
    assert res.json()["status"] == "CANCELLED"
    mo = client.get(f"/api/manufacturing-orders/{mo_id}", headers=auth_headers).json()
    assert mo["status"] != "CANCELLED"


def test_closing_an_order_cancels_its_unshipped_pick_lists(client, auth_headers, async_db_session):
    """A pick list is only a claim on its cartons (picking moves no stock). Left open
    on a closed order it hid them from every other order's Allocate from stock
    (SO-2026-08-00017's PL-00012). Closing cancels it — unless it sits on a shipment."""
    import uuid
    from app.models.pick_list import PickList
    from app.models.shipment import Shipment

    item = client.post("/api/items", json={"code": f"SOPL-{uuid.uuid4().hex[:6]}", "name": "P", "uom": "pcs"},
                       headers=auth_headers).json()

    def new_so():
        return client.post("/api/sales-orders", json={
            "po_number": f"PO-PL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
            "order_date": "2026-02-04T00:00:00",
            "lines": [{"item_id": item["id"], "qty": 5.0, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
        }, headers=auth_headers).json()

    def add_pl(so_id, shipment=False):
        async def go():
            ship = None
            if shipment:
                ship = Shipment(code=f"SHP-T{uuid.uuid4().hex[:6]}", status="STAGED")
                async_db_session.add(ship)
                await async_db_session.flush()
            pl = PickList(code=f"PL-T{uuid.uuid4().hex[:6]}", sales_order_id=uuid.UUID(so_id),
                          status="PICKED", shipment_id=ship.id if ship else None)
            async_db_session.add(pl)
            await async_db_session.flush()
            return pl.id
        return client.portal.call(go)

    def pl_status(pl_id):
        async def go():
            pl = await async_db_session.get(PickList, pl_id)
            await async_db_session.refresh(pl)
            return pl.status
        return client.portal.call(go)

    so = new_so()
    pl_id = add_pl(so["id"])
    r = client.put(f"/api/sales-orders/{so['id']}/status?status=CANCELLED&reason=customer+cancelled", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert pl_status(pl_id) == "CANCELLED"

    so2 = new_so()
    loaded = add_pl(so2["id"], shipment=True)
    r = client.put(f"/api/sales-orders/{so2['id']}/status?status=CANCELLED&reason=customer+cancelled", headers=auth_headers)
    assert r.status_code == 400 and "shipment" in r.text
    assert pl_status(loaded) == "PICKED"
