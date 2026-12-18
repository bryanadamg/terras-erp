"""SO-level "Allocate from stock": pin named packed cartons to an order line.

Pins the rules that make it safe: only unclaimed cartons packed to stock are
offered, a pinned carton is invisible to other orders' allocation and pick
lists, the last carton may overshoot what's needed but one more may not, and a
line covered by its pinned cartons reads READY without a packing order.
"""
import uuid


def _seed(client, auth_headers, async_db_session, carton_qtys, packed_for_so=None):
    """An item with one packed carton per qty, packed to stock unless `packed_for_so`."""
    from app.models.batch import Batch
    from app.models.location import Location
    from app.models.packing import PackingOrder
    from app.models.stock_balance import StockBalance

    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    item = client.post("/api/items", json={
        "code": f"ALLOC-{uuid.uuid4().hex[:6]}", "name": "Alloc FG", "uom": "pcs",
    }, headers=auth_headers).json()
    ids = []

    async def seed():
        loc = Location(code=f"ALLOC-{uuid.uuid4().hex[:6]}", name="Alloc loc")
        po = PackingOrder(code=f"PCK-{uuid.uuid4().hex[:6]}", item_id=item["id"], sales_order_id=packed_for_so)
        async_db_session.add_all([loc, po])
        await async_db_session.flush()
        for n, qty in enumerate(carton_qtys, 1):
            b = Batch(batch_number=f"PU-{uuid.uuid4().hex[:8]}", item_id=item["id"],
                      packing_order_id=po.id, package_no=n)
            async_db_session.add(b)
            await async_db_session.flush()
            async_db_session.add(StockBalance(
                item_id=item["id"], location_id=loc.id, variant_key="", batch_key=str(b.id), qty=qty,
            ))
            ids.append(str(b.id))
        await async_db_session.commit()

    client.portal.call(seed)
    return item, ids


def _so(client, auth_headers, item, qty):
    return client.post("/api/sales-orders", json={
        "po_number": f"PO-AL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": qty, "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()


def _allocate(client, auth_headers, so, batch_ids):
    return client.post(f"/api/sales-orders/{so['id']}/allocate", json={
        "lines": [{"sales_order_line_id": so["lines"][0]["id"], "batch_ids": batch_ids}],
    }, headers=auth_headers)


def _offered(client, auth_headers, so):
    [a] = client.get(f"/api/sales-orders/{so['id']}/allocation", headers=auth_headers).json()
    return a


def test_pinned_carton_is_claimed_until_released(client, auth_headers, async_db_session):
    item, (a, b) = _seed(client, auth_headers, async_db_session, [20, 20])
    so = _so(client, auth_headers, item, 30)

    line = _offered(client, auth_headers, so)
    assert line["needed"] == 30 and {c["batch_id"] for c in line["cartons"]} == {a, b}

    r = _allocate(client, auth_headers, so, [a])
    assert r.status_code == 200, r.text
    [line] = r.json()
    assert (line["allocated"], line["needed"]) == (20, 10)
    assert [c["batch_id"] for c in line["allocated_cartons"]] == [a]
    assert [c["batch_id"] for c in line["cartons"]] == [b]

    # Another order neither sees it to allocate nor can put it on a pick list.
    other = _so(client, auth_headers, item, 10)
    assert [c["batch_id"] for c in _offered(client, auth_headers, other)["cartons"]] == [b]
    assert _allocate(client, auth_headers, other, [a]).status_code == 409
    r = client.post("/api/pick-lists", json={"sales_order_id": other["id"], "lines": [{
        "sales_order_line_id": other["lines"][0]["id"], "item_id": item["id"], "qty_picked": 20, "batch_id": a,
    }]}, headers=auth_headers)
    assert r.status_code == 400 and "Allocated to another order" in r.json()["detail"]

    # The carton number rides the reservation, and releasing frees the box.
    [res] = client.get(f"/api/sales-orders/{so['id']}/reservations", headers=auth_headers).json()["reservations"]
    assert res["batch_id"] == a and res["batch_number"]
    client.post(f"/api/sales-orders/{so['id']}/reservations/{res['id']}/release", headers=auth_headers)
    assert {c["batch_id"] for c in _offered(client, auth_headers, other)["cartons"]} == {a, b}


def test_last_carton_may_overshoot_but_one_more_may_not(client, auth_headers, async_db_session):
    item, (a, b) = _seed(client, auth_headers, async_db_session, [20, 20])
    so = _so(client, auth_headers, item, 15)
    r = _allocate(client, auth_headers, so, [a, b])
    assert r.status_code == 400 and "still needed" in r.json()["detail"]
    assert _allocate(client, auth_headers, so, [a]).status_code == 200


def test_cartons_packed_for_an_open_order_are_not_offered(client, auth_headers, async_db_session):
    owner = _so(client, auth_headers, client.post("/api/items", json={
        "code": f"OWN-{uuid.uuid4().hex[:6]}", "name": "x", "uom": "pcs"}, headers=auth_headers).json(), 1)
    item, _ = _seed(client, auth_headers, async_db_session, [20], packed_for_so=owner["id"])
    so = _so(client, auth_headers, item, 20)
    assert _offered(client, auth_headers, so)["cartons"] == []


def test_order_covered_by_pinned_cartons_is_ready(client, auth_headers, async_db_session):
    item, (a, b) = _seed(client, auth_headers, async_db_session, [25, 25])
    so = _so(client, auth_headers, item, 50)
    assert so["status"] == "PENDING"

    assert _allocate(client, auth_headers, so, [a, b]).status_code == 200

    got = client.get(f"/api/sales-orders/{so['id']}", headers=auth_headers).json()
    assert got["lines"][0]["qty_packed_available"] == 50
    assert got["lines"][0]["qty_allocated"] == 50
    assert got["status"] == "READY"


def test_list_states_the_allocated_hold_in_the_alt_unit(client, auth_headers, async_db_session):
    """The "from stock" chip reads the carton's own piece count, not a kilo division."""
    from sqlalchemy import update
    from app.models.batch import Batch

    item, (a, b) = _seed(client, auth_headers, async_db_session, [20, 20])

    async def count_pieces():
        await async_db_session.execute(update(Batch).where(Batch.id.in_([uuid.UUID(a), uuid.UUID(b)])).values(alt_qty=48))
        await async_db_session.commit()
    client.portal.call(count_pieces)

    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-AL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 30, "qty2": 72, "uom2": "Pcs",
                   "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()
    assert _allocate(client, auth_headers, so, [a]).status_code == 200

    [row] = client.get(f"/api/sales-orders?search={so['po_number']}", headers=auth_headers).json()["items"]
    assert row["reserved_qty"] == 20
    assert row["reserved_alt"] == {"Pcs": 48}


def test_list_converts_a_pr_hold_through_the_lines_ordered_pair(client, auth_headers, async_db_session):
    """A PR-netted hold has no carton to count, so it scales by the line's qty2 : ordered qty."""
    from app.models.reservation import StockReservation

    item, _ = _seed(client, auth_headers, async_db_session, [])
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-AL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 30, "qty2": 72, "uom2": "Pcs",
                   "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()

    async def hold():
        async_db_session.add(StockReservation(sales_order_id=uuid.UUID(so["id"]), item_id=uuid.UUID(item["id"]),
                                              variant_key="", qty=15))
        await async_db_session.commit()
    client.portal.call(hold)

    [row] = client.get(f"/api/sales-orders?search={so['po_number']}", headers=auth_headers).json()["items"]
    assert row["reserved_qty"] == 15
    assert row["reserved_alt"] == {"Pcs": 36}


def test_offered_carton_states_the_length_of_one_alt_unit(client, auth_headers, async_db_session):
    """"2 Pic @ 36 Yd" — the per-unit length rides the carton's own packing order."""
    from sqlalchemy import select, update
    from app.models.batch import Batch
    from app.models.packing import PackingOrder

    item, (a,) = _seed(client, auth_headers, async_db_session, [13])

    async def pic_of_36_yards():
        po_id = (await async_db_session.execute(select(Batch.packing_order_id).where(Batch.id == uuid.UUID(a)))).scalar()
        await async_db_session.execute(update(PackingOrder).where(PackingOrder.id == po_id)
                                       .values(uom2="Pic", uom2_factor=36, uom2_length_uom="yard"))
        await async_db_session.execute(update(Batch).where(Batch.id == uuid.UUID(a)).values(alt_qty=2))
        await async_db_session.commit()
    client.portal.call(pic_of_36_yards)

    [c] = _offered(client, auth_headers, _so(client, auth_headers, item, 13))["cartons"]
    assert (c["alt_qty"], c["alt_uom"], c["alt_factor"], c["alt_factor_uom"]) == (2, "Pic", 36, "yard")


def test_pick_board_counts_a_pinned_carton_only_for_its_own_order(client, auth_headers, async_db_session):
    """SO-2026-11-00003: a newer order allocated the only carton, but the board's
    due-date walk handed it to an older open order and the newer one read 0 ready."""
    item, (a,) = _seed(client, auth_headers, async_db_session, [20])
    older = _so(client, auth_headers, item, 20)
    newer = client.post("/api/sales-orders", json={
        "po_number": f"PO-AL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 20, "due_date": "2026-04-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()
    assert _allocate(client, auth_headers, newer, [a]).status_code == 200

    board = {o["po_number"]: o for o in client.get("/api/pick-lists/pickable-orders", headers=auth_headers).json()}
    assert board[newer["po_number"]]["cartons_ready"] == 1
    assert board[older["po_number"]]["cartons_ready"] == 0


def test_list_matches_a_sized_pr_hold_to_its_generic_size_line(client, auth_headers, async_db_session):
    """A PR hold carries the chosen BOM's own BOMSize and attributes; the line states
    only a generic size and no attributes. Size name must bridge them, or the chip
    loses its unit and alt count ("17.5 from stock")."""
    from sqlalchemy import update
    from app.models.bom import BOM, BOMSize
    from app.models.reservation import StockReservation
    from app.models.sales import SalesOrderLine
    from app.models.size import Size

    item, _ = _seed(client, auth_headers, async_db_session, [])
    so = client.post("/api/sales-orders", json={
        "po_number": f"PO-AL-{uuid.uuid4().hex[:6]}", "customer_name": "Acme",
        "order_date": "2026-02-04T00:00:00",
        "lines": [{"item_id": item["id"], "qty": 30, "qty2": 72, "uom2": "Pcs",
                   "due_date": "2026-03-01T00:00:00", "attribute_value_ids": []}],
    }, headers=auth_headers).json()

    async def hold():
        size = Size(name=f"Z{uuid.uuid4().hex[:6]}")
        bom = BOM(code=f"BOM-{uuid.uuid4().hex[:6]}", item_id=uuid.UUID(item["id"]))
        async_db_session.add_all([size, bom])
        await async_db_session.flush()
        bs = BOMSize(bom_id=bom.id, size_id=size.id, label="L-72")
        async_db_session.add(bs)
        await async_db_session.flush()
        await async_db_session.execute(update(SalesOrderLine)
            .where(SalesOrderLine.id == uuid.UUID(so["lines"][0]["id"])).values(size_id=size.id))
        async_db_session.add(StockReservation(sales_order_id=uuid.UUID(so["id"]), item_id=uuid.UUID(item["id"]),
                                              variant_key=str(uuid.uuid4()), bom_size_id=bs.id, qty=15))
        await async_db_session.commit()
    client.portal.call(hold)

    [row] = client.get(f"/api/sales-orders?search={so['po_number']}", headers=auth_headers).json()["items"]
    assert row["reserved_qty"] == 15
    assert row["reserved_uom"] == "pcs"
    assert row["reserved_alt"] == {"Pcs": 36}
