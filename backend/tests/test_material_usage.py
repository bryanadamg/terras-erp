"""Material Usage report: a month's production draws net of voided logs, plus the
open PO qty, per item in the picked category."""
import uuid
from datetime import datetime


def test_month_usage_counts_production_draws_only(client, auth_headers, user_factory, async_db_session):
    from app.models.category import Category
    from app.models.item import Item
    from app.models.location import Location
    from app.models.purchase import PurchaseOrder, PurchaseOrderLine
    from app.models.stock_ledger import StockLedger

    tag = str(uuid.uuid4())[:8]

    async def _seed():
        cat = Category(name=f"Latex-{tag}")
        loc = Location(code=f"MU-{tag}", name="WIP")
        async_db_session.add_all([cat, loc])
        await async_db_session.flush()
        item = Item(code=f"MU-{tag}", name="Latex 37", uom="kg", category_id=cat.id)
        async_db_session.add(item)
        await async_db_session.flush()

        def led(qty, ref, when):
            return StockLedger(item_id=item.id, location_id=loc.id, qty_change=qty,
                               reference_type=ref, reference_id="x", created_at=when)
        nov, dec = datetime(2026, 11, 15), datetime(2026, 12, 2)
        po = PurchaseOrder(po_number=f"PO-MU-{tag}", status="SENT")
        async_db_session.add(po)
        await async_db_session.flush()
        async_db_session.add_all([
            led(-30, "Manufacturing Order", nov),   # used
            led(-5, "PACKING_MATERIAL", nov),       # used
            led(10, "Log Void", nov),               # a voided draw comes back
            led(-50, "Transfer", nov),              # moved, not used
            led(-7, "Manufacturing Order", dec),    # another month
            PurchaseOrderLine(purchase_order_id=po.id, item_id=item.id, qty=100, qty_received=40),
        ])
        await async_db_session.flush()
        return str(cat.id)

    cat_id = client.portal.call(_seed)

    res = client.get("/api/stock/material-usage",
                     params={"month": "2026-11", "category_id": cat_id}, headers=auth_headers)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["month"] == "2026-11"
    [row] = body["rows"]
    assert row["qty_used"] == 25
    assert row["qty_po_open"] == 60

    _, viewer = user_factory(["booking_stock.view"], "booker")
    assert client.get("/api/stock/material-usage", headers=viewer).status_code == 403
    assert client.get("/api/stock/material-usage", params={"month": "nov"}, headers=auth_headers).status_code == 400
