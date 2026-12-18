"""Sales Orders "Export Excel": one row per order line, own grant."""
import io


def test_sales_order_export_needs_grant_and_returns_xlsx(user_factory, client, auth_headers):
    from openpyxl import load_workbook
    _, viewer = user_factory(["sales_order.view"], "so-viewer")
    assert client.get("/api/sales-orders/export", headers=viewer).status_code == 403
    r = client.get("/api/sales-orders/export", params={"tz": "Asia/Jakarta"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    ws = load_workbook(io.BytesIO(r.content)).active
    assert ws["B1"].value == "SO Number" and ws["K1"].value == "Qty (Yd)"


def test_export_states_made_packed_shipped_in_the_lines_alt_unit(client, auth_headers):
    """A line sold in Pcs exports its progress in Pcs; a line without one keeps the stock unit."""
    import uuid
    from openpyxl import load_workbook
    tag = uuid.uuid4().hex[:6].upper()
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    item = client.post("/api/items", json={
        "code": f"SOX-{tag}", "name": f"Tape {tag}", "uom": "pcs", "category": "Product",
    }, headers=auth_headers).json()
    client.post("/api/sales-orders", json={
        "po_number": f"PO-SOX-{tag}", "customer_name": "Acme", "order_date": "2026-02-04T00:00:00",
        "lines": [
            {"item_id": item["id"], "qty": 30, "qty2": 72, "uom2": "Pic",
             "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []},
            {"item_id": item["id"], "qty": 5, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []},
        ],
    }, headers=auth_headers)
    r = client.get("/api/sales-orders/export", params={"search": f"PO-SOX-{tag}"}, headers=auth_headers)
    ws = load_workbook(io.BytesIO(r.content)).active
    header = [c.value for c in ws[1]]
    unit = header.index("Made/Packed/Shipped Unit")
    assert header[unit - 3:unit] == ["Made", "Packed", "Shipped"]
    assert sorted(row[unit].value for row in ws.iter_rows(min_row=2)) == ["Pic", "pcs"]


def test_export_splits_a_line_shipped_twice_into_one_row_per_shipment(client, auth_headers):
    """Each row carries its shipment, its date and only what that shipment shipped.

    Rows are committed through the sync session (the export reads another
    connection) and removed afterwards.
    """
    import uuid
    from datetime import datetime
    from openpyxl import load_workbook
    from sqlalchemy.orm import Session
    from app.db.session import engine
    from app.models.item import Item
    from app.models.pick_list import PickList, PickListLine
    from app.models.sales import SalesOrder, SalesOrderLine
    from app.models.shipment import Shipment

    tag = uuid.uuid4().hex[:6].upper()
    conn = engine.connect()
    sess = Session(conn)
    item = Item(code=f"SHX-{tag}", name="Ship FG", uom="kg")
    so = SalesOrder(po_number=f"SO-SHX-{tag}", customer_name="Ship Customer")
    sess.add_all([item, so])
    sess.flush()
    sol = SalesOrderLine(sales_order_id=so.id, item_id=item.id, qty=10)
    unshipped = SalesOrderLine(sales_order_id=so.id, item_id=item.id, qty=4)
    ships = [Shipment(code=f"SHP-{tag}-{n}", status="DISPATCHED", customer_name="Ship Customer",
                      delivery_date=datetime(2026, 12, d, 3)) for n, d in ((1, 10), (2, 15))]
    sess.add_all([sol, unshipped, *ships])
    sess.flush()
    pls = [PickList(code=f"PL-SHX-{tag}-{n}", sales_order_id=so.id, status="DISPATCHED",
                    shipment_id=s.id) for n, s in enumerate(ships)]
    sess.add_all(pls)
    sess.flush()
    sess.add_all([PickListLine(pick_list_id=pl.id, sales_order_line_id=sol.id, item_id=item.id,
                               qty_picked=q) for pl, q in zip(pls, (6, 3))])
    sess.commit()
    try:
        r = client.get("/api/sales-orders/export", params={"search": so.po_number}, headers=auth_headers)
        assert r.status_code == 200, r.text
        ws = load_workbook(io.BytesIO(r.content)).active
        h = [c.value for c in ws[1]]
        got = sorted(
            (row[h.index("Qty (Yd)")].value, row[h.index("Shipped")].value,
             row[h.index("Shipment No")].value, str(row[h.index("Ship Date")].value or "")[:10])
            for row in ws.iter_rows(min_row=2)
        )
        assert got == [
            (4, 0, None, ""),
            (10, 3, f"SHP-{tag}-2", "2026-12-15"),
            (10, 6, f"SHP-{tag}-1", "2026-12-10"),
        ]
    finally:
        sess.query(PickList).filter(PickList.id.in_([p.id for p in pls])).delete(synchronize_session=False)
        sess.query(Shipment).filter(Shipment.id.in_([s.id for s in ships])).delete(synchronize_session=False)
        sess.query(SalesOrderLine).filter(SalesOrderLine.sales_order_id == so.id).delete(synchronize_session=False)
        sess.query(SalesOrder).filter(SalesOrder.id == so.id).delete(synchronize_session=False)
        sess.query(Item).filter(Item.id == item.id).delete(synchronize_session=False)
        sess.commit()
        sess.close()
        conn.close()
