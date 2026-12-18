"""Pick Lists and Dispatch filter by the viewer's local day.

20:00 UTC on 10 Dec is 03:00 on 11 Dec in Jakarta, so it belongs to the 11th.
Rows are committed through the sync session (the list routes read another
connection) and removed afterwards.
"""
import uuid
from datetime import datetime

import pytest

LATE_UTC = datetime(2026, 12, 10, 20, 0)


@pytest.fixture
def dated_docs():
    from sqlalchemy.orm import Session
    from app.db.session import engine
    from app.models.pick_list import PickList
    from app.models.sales import SalesOrder
    from app.models.shipment import Shipment

    tag = uuid.uuid4().hex[:6].upper()
    conn = engine.connect()
    sess = Session(conn)
    so = SalesOrder(po_number=f"SO-DT-{tag}", customer_name="Date Customer")
    shp = Shipment(code=f"SHP-DT-{tag}", status="DRAFT", customer_name="Date Customer", delivery_date=LATE_UTC)
    sess.add_all([so, shp])
    sess.flush()
    pl = PickList(code=f"PL-DT-{tag}", sales_order_id=so.id, status="PICKED", created_at=LATE_UTC)
    sess.add(pl)
    sess.commit()
    yield tag
    sess.query(PickList).filter(PickList.id == pl.id).delete(synchronize_session=False)
    sess.query(Shipment).filter(Shipment.id == shp.id).delete(synchronize_session=False)
    sess.query(SalesOrder).filter(SalesOrder.id == so.id).delete(synchronize_session=False)
    sess.commit()
    sess.close()
    conn.close()


@pytest.mark.parametrize("endpoint", ["/api/pick-lists", "/api/shipments"])
def test_list_filters_by_local_day(dated_docs, endpoint, client, auth_headers):
    def codes(**days):
        r = client.get(endpoint, params={"search": dated_docs, "tz": "Asia/Jakarta", **days}, headers=auth_headers)
        assert r.status_code == 200, r.text
        return [row["code"] for row in r.json()["items"]]

    assert len(codes(date_from="2026-12-11", date_to="2026-12-11")) == 1
    assert codes(date_to="2026-12-10") == []
    assert codes(date_from="2026-12-12") == []
    assert len(codes()) == 1
