"""The Stock Ledger states a carton's move in its counted alt unit too."""
import uuid


def test_ledger_row_carries_the_cartons_alt_count(client, auth_headers, async_db_session):
    from app.models.batch import Batch
    from app.models.location import Location
    from app.models.packing import PackingOrder
    from app.models.stock_ledger import StockLedger

    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={
        "code": f"LGA-{uuid.uuid4().hex[:6]}", "name": "Ledger alt FG", "uom": "kg",
    }, headers=auth_headers).json()

    async def seed():
        loc = Location(code=f"LGA-{uuid.uuid4().hex[:6]}", name="Ledger alt loc")
        po = PackingOrder(code=f"PCK-{uuid.uuid4().hex[:6]}", item_id=item["id"], uom2="Pcs")
        async_db_session.add_all([loc, po])
        await async_db_session.flush()
        carton = Batch(batch_number=f"PU-{uuid.uuid4().hex[:8]}", item_id=item["id"],
                       packing_order_id=po.id, weight_kg=10, alt_qty=12)
        plain = Batch(batch_number=f"LOT-{uuid.uuid4().hex[:8]}", item_id=item["id"])
        async_db_session.add_all([carton, plain])
        await async_db_session.flush()
        async_db_session.add_all([
            StockLedger(item_id=item["id"], location_id=loc.id, qty_change=10, batch_id=carton.id,
                        reference_type="PACKING", reference_id="in"),
            StockLedger(item_id=item["id"], location_id=loc.id, qty_change=-5, batch_id=carton.id,
                        reference_type="ADJUSTMENT", reference_id="half"),
            StockLedger(item_id=item["id"], location_id=loc.id, qty_change=3, batch_id=plain.id,
                        reference_type="ADJUSTMENT", reference_id="plain"),
        ])
        await async_db_session.commit()
    client.portal.call(seed)

    rows = client.get(f"/api/stock?search={item['code']}", headers=auth_headers).json()["items"]
    got = {r["reference_id"]: (r["alt_qty_change"], r["alt_uom"]) for r in rows}
    assert got == {"in": (12, "Pcs"), "half": (-6, "Pcs"), "plain": (None, None)}
