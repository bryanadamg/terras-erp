"""Re-shading a sales-order line after greige but before dyeing.

The line's qty is fixed once anything is made behind it, but its colour can still
move until dyeing begins — and it must move on the root MO too, since the colour
is part of how an MO pegs to its line.
"""
import uuid


def _seed(client, auth_headers, async_db_session):
    from app.models.bom import BOM
    from app.models.color import Color
    from app.models.manufacturing import ManufacturingOrder, MOCompletion, MODependency
    from app.models.routing import WorkCenter
    from app.models.work_order import WorkOrder

    tag = uuid.uuid4().hex[:6]
    client.post("/api/uoms", json={"name": "yd"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"RC-{tag}", "name": "Recolour FG", "uom": "yd"}, headers=auth_headers).json()
    out = {"item": item}

    async def seed():
        a, b = Color(code=f"CA-{tag}", name="Abu"), Color(code=f"CB-{tag}", name="Biru")
        bom = BOM(code=f"BOM-RC-{tag}", item_id=item["id"])
        wc = WorkCenter(code=f"DYE-{tag}", name="Jet", center_type="DYEING")
        async_db_session.add_all([a, b, bom, wc])
        await async_db_session.flush()
        out.update(a=str(a.id), b=str(b.id), bom=bom, wc=wc)
        await async_db_session.commit()

    client.portal.call(seed)
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-RC-{tag}", "customer_name": "Acme", "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 100, "color_id": out["a"], "attribute_value_ids": []}],
    }, headers=auth_headers).json()
    out["so"] = so

    async def plan():
        root = ManufacturingOrder(code=f"MO-RC-{tag}", bom_id=out["bom"].id, item_id=item["id"], qty=100,
                                  sales_order_id=so["id"], color_id=out["a"])
        greige = ManufacturingOrder(code=f"MO-RCG-{tag}", bom_id=out["bom"].id, item_id=item["id"], qty=100,
                                    is_shared_component=True)
        async_db_session.add_all([root, greige])
        await async_db_session.flush()
        dye = WorkOrder(manufacturing_order_id=root.id, name="Dye", work_center_id=out["wc"].id)
        async_db_session.add_all([
            dye,
            MODependency(dependent_mo_id=root.id, required_mo_id=greige.id, qty=100),
            MOCompletion(mo_id=greige.id, qty_completed=40),
        ])
        await async_db_session.commit()
        out.update(root_id=root.id, dye_id=dye.id)

    client.portal.call(plan)
    return out


def _put(client, auth_headers, so, **line):
    l0 = so["lines"][0]
    return client.put(f"/api/sales-orders/{so['id']}", json={
        "po_number": so["po_number"], "customer_name": so["customer_name"],
        "lines": [{"id": l0["id"], "item_id": l0["item_id"], "qty": l0["qty"], "color_id": l0["color_id"],
                   "attribute_value_ids": [], **line}],
    }, headers=auth_headers)


def test_greige_made_line_takes_a_new_colour_but_not_a_new_qty(client, auth_headers, async_db_session):
    from sqlalchemy import select
    from app.models.manufacturing import ManufacturingOrder
    from app.models.work_order import WorkOrder

    s = _seed(client, auth_headers, async_db_session)
    r = _put(client, auth_headers, s["so"], qty=120)
    assert r.status_code == 400 and "quantity" in r.text

    r = _put(client, auth_headers, s["so"], color_id=s["b"])
    assert r.status_code == 200, r.text
    assert r.json()["lines"][0]["color_id"] == s["b"]

    async def check():
        mo = (await async_db_session.execute(
            select(ManufacturingOrder.color_id).filter(ManufacturingOrder.id == s["root_id"]))).scalar_one()
        assert str(mo) == s["b"]
        # Dyeing now begins: the shade is fixed from here.
        wo = (await async_db_session.execute(select(WorkOrder).filter(WorkOrder.id == s["dye_id"]))).scalar_one()
        wo.status = "IN_PROGRESS"
        await async_db_session.commit()

    client.portal.call(check)
    so = client.get(f"/api/sales-orders/{s['so']['id']}", headers=auth_headers).json()
    r = _put(client, auth_headers, so, color_id=s["a"])
    assert r.status_code == 400 and "dyeing" in r.text
