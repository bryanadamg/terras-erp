"""A whole-lot QC reject and its dispose keep the reason on the ledger rows they write,
not only in the audit log, so the Stock Ledger says why the lot moved or left."""
import uuid


def test_reject_and_dispose_reasons_reach_the_ledger(client, auth_headers, async_db_session):
    from app.models.location import Location

    sfx = uuid.uuid4().hex[:6].upper()
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"RJR-{sfx}", "name": "rj", "uom": "kg"}, headers=auth_headers).json()
    ids = {}

    async def seed():
        store, defect = Location(code=f"RJS-{sfx}", name="store"), Location(code=f"RJD-{sfx}", name="defect")
        async_db_session.add_all([store, defect])
        await async_db_session.commit()
        ids["defect"] = str(defect.id)
    client.portal.call(seed)

    lot = client.post("/api/batches", json={"item_id": item["id"]}, headers=auth_headers).json()
    assert client.post("/api/stock", json={"item_code": item["code"], "location_code": f"RJS-{sfx}", "qty": 4,
                                           "batch_id": lot["id"]}, headers=auth_headers).status_code == 201

    r = client.post(f"/api/batches/{lot['id']}/reject", json={"reason": "holes in selvedge", "location_id": ids["defect"]},
                    headers=auth_headers)
    assert r.status_code == 200, r.text
    r = client.post(f"/api/batches/{lot['id']}/dispose", json={"reason": "sold as rags"}, headers=auth_headers)
    assert r.status_code == 200, r.text

    rows = client.get(f"/api/stock?search={item['code']}", headers=auth_headers).json()["items"]
    notes = {(x["reference_type"], x["notes"]) for x in rows if x["reference_type"] != "manual"}
    assert notes == {("QC_REJECT", "holes in selvedge"), ("QC Dispose", "sold as rags")}
