"""Re-dyeing a rejected finished lot under a new MO: the log swaps the greige for the
finished item itself, so the lot is consumed as it is and no greige is drawn."""
import uuid

import pytest

from tests.test_dyeing_output_lot import _logged_lots, _setup_dyeing_wo


@pytest.mark.parametrize("n_lots", [1, 2])
def test_rejected_finished_lots_are_consumed_in_place_of_greige(client, auth_headers, async_db_session, n_lots):
    mo_id, wo_id, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, wo_qty=4.0, runs=1)
    mo = client.get(f"/api/manufacturing-orders/{mo_id}", headers=auth_headers).json()
    wo = next(w for w in mo["work_orders"] if w["id"] == wo_id)
    line_loc = wo.get("input_location_id") or wo["input_location"]["id"]
    fg = mo["item_id"]
    greige = mo["bom"]["lines"][0]["item_id"]

    lots = []
    for _ in range(n_lots):
        r = client.post("/api/batches", json={"item_id": fg, "qty": 4.0 / n_lots, "location_id": line_loc}, headers=auth_headers)
        assert r.status_code == 200, r.text
        lots.append(r.json()["id"])
    statuses = client.get("/api/quarantine/statuses", headers=auth_headers).json()
    reject = next(s for s in statuses if s["value"] == "Reject")
    r = client.post("/api/quarantine/status", json={"batch_ids": lots, "status_value_id": reject["id"]}, headers=auth_headers)
    assert r.status_code == 200, r.text

    # What useWOLogForm posts: the substitute row, plus one lot or several with their draw.
    body = {"qty_completed": 4.0, "work_order_id": wo_id, "actual_items": [{"item_id": fg, "qty_used": 4.0}]}
    if n_lots == 1:
        body["consumed_batches"] = lots
    else:
        body["consumed_lots"] = [{"batch_id": b, "qty": 4.0 / n_lots} for b in lots]
    r = client.post(f"/api/manufacturing-orders/{mo_id}/completions", json=body, headers=auth_headers)
    assert r.status_code == 200, r.text

    from sqlalchemy import func, select
    from app.models.batch import BatchConsumption
    from app.models.stock_balance import StockBalance

    async def _read():
        left = (await async_db_session.execute(select(func.coalesce(func.sum(StockBalance.qty), 0)).where(
            StockBalance.batch_key.in_(lots)))).scalar()
        greige_left = (await async_db_session.execute(select(func.sum(StockBalance.qty)).where(
            StockBalance.item_id == uuid.UUID(greige)))).scalar()
        links = (await async_db_session.execute(select(BatchConsumption.input_batch_id, BatchConsumption.output_batch_id).where(
            BatchConsumption.input_batch_id.in_([uuid.UUID(b) for b in lots])))).all()
        return float(left), float(greige_left), [(str(i), str(o)) for i, o in links]

    left, greige_left, links = client.portal.call(_read)
    (new_lot, _number), = _logged_lots(client, async_db_session, wo_id)
    assert left == 0
    assert greige_left == 100
    assert sorted(links) == sorted((b, new_lot) for b in lots)
