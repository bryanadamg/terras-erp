"""An attribute (or value) that any record carries is refused, never silently stripped,
and can be archived instead."""
import uuid


def _setup(client, h):
    tag = uuid.uuid4().hex[:8]
    attr = client.post("/api/attributes", json={"name": f"WARNA-{tag}", "values": [{"value": "ABU"}, {"value": "SPARE"}]}, headers=h).json()
    return tag, attr["id"], {v["value"]: v["id"] for v in attr["values"]}


def _attribute(client, h, attr_id):
    return next(a for a in client.get("/api/attributes", headers=h).json() if a["id"] == attr_id)


def test_value_used_only_on_a_bom_is_refused_not_stripped(client, auth_headers, db_session):
    """bom_values cascades, so the database alone would let this delete through."""
    from app.models.attribute import Attribute, AttributeValue
    from app.models.bom import BOM, bom_values
    from app.models.item import Item
    tag, attr_id, val = _setup(client, auth_headers)
    # Straight into the sync session: the BOM routes are async, and the two sessions
    # don't see each other's uncommitted rows in a test.
    item = Item(code=f"TOP-{tag}", name=f"TOP {tag}", uom="kg")
    item.attributes = [db_session.get(Attribute, uuid.UUID(attr_id))]
    db_session.add(item)
    db_session.flush()
    bom = BOM(code=f"B-{tag}", item_id=item.id, qty=1)
    bom.attribute_values = [db_session.get(AttributeValue, uuid.UUID(val["ABU"]))]
    db_session.add(bom)
    db_session.commit()

    usage = client.get(f"/api/attributes/{attr_id}/usage", headers=auth_headers).json()
    assert usage == {"used_by": [{"label": "BOMs", "count": 1}], "value_count": 2, "item_count": 1}

    for url in (f"/api/attributes/values/{val['ABU']}", f"/api/attributes/{attr_id}"):
        r = client.delete(url, headers=auth_headers)
        assert r.status_code == 400 and "1 BOMs" in r.json()["detail"], r.text
    kept = db_session.execute(bom_values.select().where(bom_values.c.bom_id == bom.id)).all()
    assert [str(k.attribute_value_id) for k in kept] == [val["ABU"]]

    # A value nothing uses still goes.
    assert client.delete(f"/api/attributes/values/{val['SPARE']}", headers=auth_headers).status_code == 200


def test_archive_restore_and_delete_unused(client, auth_headers):
    tag, attr_id, _ = _setup(client, auth_headers)
    assert _attribute(client, auth_headers, attr_id)["archived"] is False
    r = client.put(f"/api/attributes/{attr_id}", json={"archived": True}, headers=auth_headers)
    assert r.status_code == 200, r.text
    # Still listed with its values: old records resolve their names from here.
    a = _attribute(client, auth_headers, attr_id)
    assert a["archived"] is True and a["name"] == f"WARNA-{tag}" and len(a["values"]) == 2
    # A rename alone leaves the flag as it is.
    client.put(f"/api/attributes/{attr_id}", json={"name": f"OLD-{tag}"}, headers=auth_headers)
    assert _attribute(client, auth_headers, attr_id)["archived"] is True
    client.put(f"/api/attributes/{attr_id}", json={"archived": False}, headers=auth_headers)
    assert _attribute(client, auth_headers, attr_id)["archived"] is False
    assert client.delete(f"/api/attributes/{attr_id}", headers=auth_headers).status_code == 200


def test_system_attribute_cannot_be_archived(client, auth_headers, db_session):
    from app.models.attribute import Attribute
    attr = Attribute(name=f"SYS-{uuid.uuid4().hex[:8]}", is_system=True)
    db_session.add(attr)
    db_session.commit()
    r = client.put(f"/api/attributes/{attr.id}", json={"archived": True}, headers=auth_headers)
    assert r.status_code == 400, r.text
