"""MO list filters: with / without a sales order (direct or via its production run), and status."""
import uuid


def test_mo_list_filters_by_sales_order_link_and_status(client, auth_headers, async_db_session):
    from app.models.manufacturing import ManufacturingOrder
    from app.models.production_run import ProductionRun
    from app.models.sales import SalesOrder
    from tests.test_dyeing_output_lot import _setup_dyeing_wo

    root_id, _wo, _runs = _setup_dyeing_wo(client, auth_headers, async_db_session, runs=0)
    tag = uuid.uuid4().hex[:6]

    async def _seed():
        root = await async_db_session.get(ManufacturingOrder, uuid.UUID(root_id))
        so = SalesOrder(po_number=f"PO-F-{tag}", customer_name="Cust")
        async_db_session.add(so)
        await async_db_session.flush()
        pr = ProductionRun(code=f"PR-F-{tag}", sales_order_id=so.id)
        async_db_session.add(pr)
        await async_db_session.flush()
        mk = lambda code, **kw: ManufacturingOrder(code=code, bom_id=root.bom_id, item_id=root.item_id, qty=1, **kw)
        direct, via_run, bare = mk(f"MO-F-{tag}-D", sales_order_id=so.id), mk(f"MO-F-{tag}-R", production_run_id=pr.id), \
            mk(f"MO-F-{tag}-N", status="CANCELLED")
        async_db_session.add_all([direct, via_run, bare])
        await async_db_session.flush()
        return {str(direct.id): "D", str(via_run.id): "R", str(bare.id): "N"}
    names = client.portal.call(_seed)

    def codes(qs):
        res = client.get(f"/api/manufacturing-orders?search=MO-F-{tag}&{qs}", headers=auth_headers)
        assert res.status_code == 200, res.text
        return sorted(names[m["id"]] for m in res.json()["items"])

    assert codes("") == ["D", "N", "R"]
    assert codes("has_sales_order=true") == ["D", "R"]
    assert codes("has_sales_order=false") == ["N"]
    assert codes("status=CANCELLED") == ["N"]
    assert codes("status=PENDING&has_sales_order=true") == ["D", "R"]
