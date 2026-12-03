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
