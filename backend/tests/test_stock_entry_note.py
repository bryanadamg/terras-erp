"""A stock entry's free note lands in the ledger's Notes, not the 64-char reference."""
import uuid


def test_long_note_saves_and_shows_in_the_ledger(client, auth_headers, async_db_session):
    from app.models.location import Location

    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"ADJ-{uuid.uuid4().hex[:6]}", "name": "x", "uom": "kg"},
                       headers=auth_headers).json()
    code = f"ADJ-{uuid.uuid4().hex[:6]}"

    async def seed():
        async_db_session.add(Location(code=code, name="adj"))
        await async_db_session.commit()
    client.portal.call(seed)

    note = "found an extra roll behind the rack near the dyeing area, recounted twice"
    r = client.post("/api/stock", json={"item_code": item["code"], "location_code": code, "qty": 5,
                                        "reference_type": "adjustment", "reference_id": "Count correction",
                                        "notes": note}, headers=auth_headers)
    assert r.status_code == 201, r.text

    [row] = client.get(f"/api/stock?search={item['code']}", headers=auth_headers).json()["items"]
    assert (row["reference_id"], row["notes"]) == ("Count correction", note)
