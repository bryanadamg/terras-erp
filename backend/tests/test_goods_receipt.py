"""Goods receipts: per-line receiving warehouse, voiding a wrong receipt."""
import uuid

import pytest


@pytest.fixture
def real_refs():
    """Supplier + two locations committed to the real DB: partners/locations are
    sync routes, invisible to the async session the purchase routes run in."""
    from app.db.session import engine
    from sqlalchemy.orm import Session as SASession
    from app.models.partner import Partner
    from app.models.location import Location
    sfx = uuid.uuid4().hex[:6].upper()
    conn = engine.connect()
    sess = SASession(conn)
    sup = Partner(name=f"GR Sup {sfx}", type="SUPPLIER", active=True)
    locs = [Location(code=f"GR{i}-{sfx}", name=f"GR{i}-{sfx}") for i in range(2)]
    sess.add_all([sup, *locs])
    sess.commit()
    ids = (str(sup.id), [str(l.id) for l in locs], sfx)
    yield ids
    for obj in (*locs, sup):
        sess.delete(obj)
    sess.commit()
    sess.close()
    conn.close()


def _seed_po(client, h, refs, n_lines=2):
    sup_id, loc_ids, sfx = refs
    client.post("/api/uoms", json={"name": "kg"}, headers=h)
    items = []
    for i in range(n_lines):
        r = client.post("/api/items", json={"code": f"GRI{i}-{sfx}", "name": f"GR item {i}", "uom": "kg"}, headers=h)
        assert r.status_code in (200, 201), r.text
        items.append(r.json())
    po = client.post("/api/purchase-orders", json={
        "po_number": f"PO-GR-{sfx}", "supplier_id": sup_id, "target_location_id": loc_ids[0],
        "lines": [{"item_id": it["id"], "qty": 10, "unit_price": 1} for it in items],
    }, headers=h)
    assert po.status_code == 200, po.text
    return po.json(), loc_ids, items


def _on_hand(client, h, item_id):
    rows = client.get("/api/stock/balance", headers=h).json()
    return {r["location_id"]: float(r["qty"]) for r in rows if r["item_id"] == item_id}


def test_receipt_line_can_go_to_its_own_warehouse(real_refs, client, auth_headers):
    po, locs, items = _seed_po(client, auth_headers, real_refs)
    l0, l1 = po["lines"]
    r = client.post(f"/api/purchase-orders/{po['id']}/receipts", json={
        "location_id": locs[0],
        "lines": [
            {"po_line_id": l0["id"], "qty_received": 4},
            {"po_line_id": l1["id"], "qty_received": 6, "location_id": locs[1]},
        ],
    }, headers=auth_headers)
    assert r.status_code == 200, r.text
    by_line = {ln["po_line_id"]: ln for ln in r.json()["lines"]}
    assert by_line[l0["id"]]["location_id"] is None
    assert by_line[l1["id"]]["location_id"] == locs[1]
    assert _on_hand(client, auth_headers, items[0]["id"]) == {locs[0]: 4}
    assert _on_hand(client, auth_headers, items[1]["id"]) == {locs[1]: 6}


def test_void_receipt_takes_stock_back_and_reopens_the_po(real_refs, client, auth_headers):
    po, locs, items = _seed_po(client, auth_headers, real_refs, n_lines=1)
    (line,) = po["lines"]
    gr = client.post(f"/api/purchase-orders/{po['id']}/receipts", json={
        "lines": [{"po_line_id": line["id"], "qty_received": 10, "location_id": locs[1]}],
    }, headers=auth_headers).json()
    assert _on_hand(client, auth_headers, items[0]["id"]) == {locs[1]: 10}

    r = client.delete(f"/api/purchase-orders/receipts/{gr['id']}", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert _on_hand(client, auth_headers, items[0]["id"]).get(locs[1], 0) == 0
    after = next(p for p in client.get("/api/purchase-orders", headers=auth_headers).json()["items"] if p["id"] == po["id"])
    assert after["status"] == "DRAFT"
    assert after["receipts"] == []
    assert float(after["lines"][0]["qty_received"]) == 0


def test_void_receipt_refused_once_stock_is_used(real_refs, client, auth_headers):
    po, locs, items = _seed_po(client, auth_headers, real_refs, n_lines=1)
    (line,) = po["lines"]
    gr = client.post(f"/api/purchase-orders/{po['id']}/receipts", json={
        "lines": [{"po_line_id": line["id"], "qty_received": 10}],
    }, headers=auth_headers).json()
    r = client.post("/api/stock/transfer", json={
        "item_id": items[0]["id"], "from_location_id": locs[0], "to_location_id": locs[1], "qty": 4,
    }, headers=auth_headers)
    assert r.status_code == 201, r.text
    r = client.delete(f"/api/purchase-orders/receipts/{gr['id']}", headers=auth_headers)
    assert r.status_code == 400, r.text


def test_purchase_report_lines_and_receipts(real_refs, client, auth_headers):
    from openpyxl import load_workbook
    import io
    sup_id, locs, _ = real_refs
    po, locs, items = _seed_po(client, auth_headers, real_refs)
    l0, l1 = po["lines"]
    client.post(f"/api/purchase-orders/{po['id']}/receipts", json={
        "location_id": locs[0],
        "lines": [
            {"po_line_id": l0["id"], "qty_received": 4},
            {"po_line_id": l1["id"], "qty_received": 6, "location_id": locs[1]},
        ],
    }, headers=auth_headers)

    lines = client.get("/api/purchase-orders/report/lines", params={"supplier_id": sup_id}, headers=auth_headers).json()
    assert {r["item_code"] for r in lines["items"]} == {it["code"] for it in items}
    assert lines["amount"] == 20

    rec = client.get("/api/purchase-orders/report/receipts",
                     params={"supplier_id": sup_id, "location_id": locs[1]}, headers=auth_headers).json()
    assert [(r["item_code"], r["qty"], r["warehouse"]) for r in rec["items"]] == [(items[1]["code"], 6, f"GR1-{real_refs[2]}")]

    x = client.get("/api/purchase-orders/report/receipts/export", params={"supplier_id": sup_id}, headers=auth_headers)
    assert x.status_code == 200, x.text
    ws = load_workbook(io.BytesIO(x.content)).active
    assert ws["A1"].value == "Receipt Date" and ws.max_row == 1 + 2 + 2  # header, 2 rows, blank + footer



def test_report_search_finds_a_po_by_its_surat_jalan(real_refs, client, auth_headers):
    """The PO list finds an order by its receipt's surat jalan no.; exporting that
    search must not come back empty."""
    import uuid
    sj = f"SJ-RPT-{uuid.uuid4().hex[:8]}"
    po, locs, items = _seed_po(client, auth_headers, real_refs, n_lines=1)
    (line,) = po["lines"]
    r = client.post(f"/api/purchase-orders/{po['id']}/receipts", json={
        "delivery_note_number": sj, "lines": [{"po_line_id": line["id"], "qty_received": 3}],
    }, headers=auth_headers)
    assert r.status_code == 200, r.text

    listed = client.get("/api/purchase-orders", params={"search": sj}, headers=auth_headers).json()["items"]
    assert [p["id"] for p in listed] == [po["id"]]
    for kind in ("lines", "receipts"):
        rows = client.get(f"/api/purchase-orders/report/{kind}", params={"search": sj}, headers=auth_headers).json()["items"]
        assert {r["item_code"] for r in rows} == {items[0]["code"]}, kind


def test_cancel_reopen_and_no_delete_once_received(real_refs, client, auth_headers):
    """A supplier cancel before delivery cancels the PO; once goods are in, delete is
    refused (it would strand the booked stock), and a short close can be reopened
    for a late delivery."""
    po, locs, _items = _seed_po(client, auth_headers, real_refs, n_lines=1)
    url = f"/api/purchase-orders/{po['id']}"
    assert client.patch(f"{url}/cancel", headers=auth_headers).json()["status"] == "CANCELLED"
    assert client.patch(f"{url}/reopen", headers=auth_headers).json()["status"] == "DRAFT"

    (line,) = po["lines"]
    gr = client.post(f"{url}/receipts", json={
        "lines": [{"po_line_id": line["id"], "qty_received": 4, "location_id": locs[0]}],
    }, headers=auth_headers)
    assert gr.status_code == 200, gr.text
    assert client.patch(f"{url}/cancel", headers=auth_headers).status_code == 400
    assert client.delete(url, headers=auth_headers).status_code == 400

    assert client.patch(f"{url}/close", headers=auth_headers).json()["status"] == "RECEIVED"
    assert client.patch(f"{url}/reopen", headers=auth_headers).json()["status"] == "RECEIVING"
