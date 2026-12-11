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


def test_location_usage_is_what_left_it(client, auth_headers, async_db_session):
    """With a location picked, Used is what left it — every movement or draw out of
    it, net of returns, reversals and voids; bin-to-bin moves inside it, stock moved
    in from elsewhere, receipts and count adjustments don't count."""
    from app.models.category import Category
    from app.models.item import Item
    from app.models.location import Location
    from app.models.stock_ledger import StockLedger

    tag = str(uuid.uuid4())[:8]

    async def _seed():
        cat = Category(name=f"Yarn-{tag}")
        store = Location(code=f"RM-{tag}", name="Raw Material Store")
        wip = Location(code=f"WIP-{tag}", name="WIP")
        async_db_session.add_all([cat, store, wip])
        await async_db_session.flush()
        bin_ = Location(code=f"RM-{tag}-A1", name="A1", parent_id=store.id)
        item = Item(code=f"YN-{tag}", name="Yarn 150D", uom="kg", category_id=cat.id)
        async_db_session.add_all([bin_, item])
        await async_db_session.flush()

        when = datetime(2026, 11, 10)

        def led(loc, qty, ref, ref_id="x", group=None):
            return StockLedger(item_id=item.id, location_id=loc.id, qty_change=qty, reference_type=ref,
                               reference_id=ref_id, transfer_group_id=group, created_at=when)
        out, back, inner, inbound = (uuid.uuid4() for _ in range(4))
        wo = str(uuid.uuid4())
        async_db_session.add_all([
            led(store, -40, "Transfer", group=out), led(wip, 40, "Transfer", group=out),         # out: 40
            led(wip, -15, "Transfer Reversal", str(out)), led(store, 15, "Transfer Reversal", str(out)),  # 15 back
            led(store, -20, "Transfer", group=inner), led(bin_, 20, "Transfer", group=inner),    # internal: 0
            led(wip, -9, "Transfer", group=inbound), led(store, 9, "Transfer", group=inbound),   # moved in: 0
            led(bin_, -12, "Staging", wo), led(wip, 12, "Staging", wo),                          # staged out 12
            led(wip, -2, "Staging", wo), led(bin_, 2, "Staging", wo),                            # 2 returned
            led(store, -3, "Manufacturing Order"),                                               # drawn there: 3
            led(store, 1, "Log Void"),                                                           # 1 of it voided
            led(wip, -100, "Manufacturing Order"),                                               # drawn elsewhere
            led(bin_, -4, "QC_REJECT", "LOT-R"), led(wip, 4, "QC_REJECT", "LOT-R"),              # rejected out: 4
            led(store, -6, "Beam Mount", "loom"), led(wip, 6, "Beam Mount", "loom"),             # mounted out: 6
            led(bin_, -5, "Split", "LOT-S"), led(bin_, 5, "Split", "LOT-S"),                     # split in place: 0
            led(store, 70, "Goods Receipt"), led(store, -2, "adjustment"),                       # not usage
            StockLedger(item_id=item.id, location_id=store.id, qty_change=2, reference_type="Log Void",
                        reference_id="x", created_at=datetime(2026, 12, 3)),                      # Dec: void only
        ])
        await async_db_session.flush()
        return str(cat.id), f"{store.id},{bin_.id}"

    cat_id, locs = client.portal.call(_seed)

    res = client.get("/api/stock/material-usage",
                     params={"month": "2026-11", "category_id": cat_id, "location_id": locs}, headers=auth_headers)
    assert res.status_code == 200, res.text
    [row] = res.json()["rows"]
    assert row["qty_used"] == 40 - 15 + 12 - 2 + 3 - 1 + 4 + 6
    assert row["qty_on_hand"] == 0  # no balances seeded: stock is read for the location only

    [all_locs] = client.get("/api/stock/material-usage",
                            params={"month": "2026-11", "category_id": cat_id}, headers=auth_headers).json()["rows"]
    assert all_locs["qty_used"] == 102  # plant-wide: production draws net of voids only

    # December only sees November's draw voided back: no usage, not negative usage.
    for params in ({}, {"location_id": locs}):
        [dec] = client.get("/api/stock/material-usage", headers=auth_headers,
                           params={"month": "2026-12", "category_id": cat_id, **params}).json()["rows"]
        assert dec["qty_used"] == 0
