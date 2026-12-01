"""An unsuggested carton is scanned onto the SO line of ITS colour.

One SO ordered the same item in RED and NAVY. Scanning a NAVY carton the plan
didn't suggest used to land it on the first same-item line — RED — so RED read as
shipped and NAVY stayed outstanding. Rows are committed through the sync session
(async routes read another connection), as in test_pick_scan_carton_qty.
"""
import uuid

import pytest


@pytest.fixture
def two_colour_order():
    from sqlalchemy.orm import Session
    from app.db.session import engine
    from app.models.batch import Batch
    from app.models.color import Color
    from app.models.item import Item
    from app.models.location import Location
    from app.models.packing import PackingOrder
    from app.models.pick_list import PickList
    from app.models.sales import SalesOrder, SalesOrderLine
    from app.models.stock_balance import StockBalance

    conn = engine.connect()
    sess = Session(conn)
    tag = uuid.uuid4().hex[:6]
    loc = Location(code=f"PSC-{tag}", name="FG", location_type="warehouse")
    item = Item(code=f"PSC-{tag}", name="Two Colour FG", uom="kg")
    red = Color(code=f"RED-{tag}", name=f"RED-{tag}")
    navy = Color(code=f"NAVY-{tag}", name=f"NAVY-{tag}")
    sess.add_all([loc, item, red, navy])
    sess.flush()
    so = SalesOrder(po_number=f"SO-PSC-{tag}", customer_name="Colour Customer")
    po = PackingOrder(code=f"PCK-PSC-{tag}", item_id=item.id)
    sess.add_all([so, po])
    sess.flush()
    red_line = SalesOrderLine(sales_order_id=so.id, item_id=item.id, qty=10, color_id=red.id)
    navy_line = SalesOrderLine(sales_order_id=so.id, item_id=item.id, qty=10, color_id=navy.id)
    navy_carton = Batch(batch_number=f"PU-NAVY-{tag}", item_id=item.id, packing_order_id=po.id)
    pl = PickList(code=f"PL-PSC-{tag}", sales_order_id=so.id, status="DRAFT")
    sess.add_all([red_line, navy_line, navy_carton, pl])
    sess.flush()
    sess.add(StockBalance(item_id=item.id, location_id=loc.id, variant_key=f"c:{navy.id}",
                          batch_key=str(navy_carton.id), qty=3))
    sess.commit()
    yield {"pl": str(pl.id), "code": navy_carton.batch_number,
           "red_line": str(red_line.id), "navy_line": str(navy_line.id)}

    sess.query(StockBalance).filter(StockBalance.item_id == item.id).delete(synchronize_session=False)
    sess.query(PickList).filter(PickList.id == pl.id).delete(synchronize_session=False)
    sess.query(Batch).filter(Batch.id == navy_carton.id).delete(synchronize_session=False)
    sess.query(SalesOrderLine).filter(SalesOrderLine.sales_order_id == so.id).delete(synchronize_session=False)
    sess.query(PackingOrder).filter(PackingOrder.id == po.id).delete(synchronize_session=False)
    sess.query(SalesOrder).filter(SalesOrder.id == so.id).delete(synchronize_session=False)
    sess.query(Color).filter(Color.id.in_([red.id, navy.id])).delete(synchronize_session=False)
    sess.query(Item).filter(Item.id == item.id).delete(synchronize_session=False)
    sess.query(Location).filter(Location.id == loc.id).delete(synchronize_session=False)
    sess.commit()
    sess.close()
    conn.close()


def test_scanned_carton_goes_on_its_own_colour_line(two_colour_order, client, auth_headers):
    r = client.post(f"/api/pick-lists/{two_colour_order['pl']}/scan",
                    json={"code": two_colour_order["code"]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    (line,) = r.json()["lines"]
    assert line["sales_order_line_id"] == two_colour_order["navy_line"]


def test_explicit_carton_on_the_wrong_colour_line_is_refused(two_colour_order, client, auth_headers):
    from app.models.batch import Batch  # noqa: F401  (carton id read back below)
    pl = client.get(f"/api/pick-lists/{two_colour_order['pl']}", headers=auth_headers).json()
    carton = client.post(f"/api/pick-lists/{two_colour_order['pl']}/scan",
                         json={"code": two_colour_order["code"]}, headers=auth_headers).json()["lines"][0]
    r = client.put(f"/api/pick-lists/{two_colour_order['pl']}", headers=auth_headers, json={
        "source_location_id": pl.get("source_location_id"),
        "lines": [{"sales_order_line_id": two_colour_order["red_line"], "batch_id": carton["batch_id"],
                   "item_id": carton["item_id"], "qty_picked": 3}],
    })
    assert r.status_code == 400, r.text
    assert "colour" in r.json()["detail"]
