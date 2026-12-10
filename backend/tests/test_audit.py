def test_audit_logging(client, auth_headers):
    # Perform an action
    client.post("/api/uoms", json={"name": "AuditUnit"}, headers=auth_headers)
    
    # Check Logs
    res = client.get("/api/audit-logs", headers=auth_headers)
    assert res.status_code == 200
    # Paginated envelope, not a bare list — `logs[0]` on the response dict raised
    # KeyError (and `len(dict) > 0` passed vacuously by counting its keys).
    body = res.json()
    logs = body["items"]
    assert body["total"] > 0
    assert len(logs) > 0

    # Verify latest log
    latest = logs[0]
    assert latest["action"] == "CREATE"
    assert "AuditUnit" in str(latest["changes"]) or "AuditUnit" in latest["details"]


def test_log_activity_leaves_caller_transaction_alone(client, async_db_session):
    """commit=False must not commit the caller's pending work, and a failed audit
    write must not roll it back."""
    import uuid
    from sqlalchemy import select
    from app.models.audit import AuditLog
    from app.models.category import Category
    from app.services import audit_service

    async def run():
        db = async_db_session
        # Pending work audited before the caller's commit, then abandoned.
        cat = Category(name=f"audit-a-{uuid.uuid4().hex[:6]}")
        db.add(cat)
        await audit_service.log_activity(db, None, "CREATE", "Category", cat.id, commit=False)
        await db.rollback()
        assert (await db.execute(select(Category).filter(Category.id == cat.id))).first() is None
        assert (await db.execute(select(AuditLog).filter(AuditLog.entity_id == str(cat.id)))).first() is None

        # A failing audit (unknown user FK) must leave the caller's work in place.
        cat2 = Category(name=f"audit-b-{uuid.uuid4().hex[:6]}")
        db.add(cat2)
        await audit_service.log_activity(db, uuid.uuid4(), "CREATE", "Category", cat2.id, commit=False)
        assert (await db.execute(select(Category).filter(Category.id == cat2.id))).first() is not None

    client.portal.call(run)


def test_audit_entity_types_lists_logged_types(client, auth_headers):
    client.post("/api/uoms", json={"name": "AuditUnitTypes"}, headers=auth_headers)
    res = client.get("/api/audit-logs/entity-types", headers=auth_headers)
    assert res.status_code == 200
    assert "UOM" in res.json()


def test_audit_changes_are_old_new_pairs():
    from decimal import Decimal
    from app.services.audit_service import diff, added
    # Only moved fields; Decimal vs float of the same value is not a move.
    assert diff({"qty": Decimal("4.0000"), "notes": "a", "x": None},
                {"qty": 4, "notes": "b", "x": None}) == {"notes": ["a", "b"]}
    assert diff({"x": None}, {"x": 0}) == {"x": [None, 0]}
    assert added({"code": "C1"}) == {"code": [None, "C1"]}


def test_audit_log_view_opens_the_page_and_records_show_their_own_history(user_factory, client, auth_headers):
    """The Audit Logs page is reached with audit_log.view, so its list and filter
    must not demand admin; a record's history pane needs only a login. Rows carry
    the actor's name because the user list is admin-only."""
    import uuid
    name = f"AuditNamed-{uuid.uuid4().hex[:6]}"
    uom = client.post("/api/uoms", json={"name": name}, headers=auth_headers).json()

    _, auditor = user_factory(["audit_log.view"], "auditor")
    res = client.get("/api/audit-logs", headers=auditor)
    assert res.status_code == 200, res.text
    assert client.get("/api/audit-logs/entity-types", headers=auditor).status_code == 200

    _, clerk = user_factory(["item.view"], "clerk")
    assert client.get("/api/audit-logs", headers=clerk).status_code == 403
    scoped = client.get("/api/audit-logs", params={"entity_type": "UOM", "entity_id": uom["id"]}, headers=clerk)
    assert scoped.status_code == 200, scoped.text
    [row] = scoped.json()["items"]
    assert row["user_name"]
