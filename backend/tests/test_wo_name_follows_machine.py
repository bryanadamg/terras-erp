from app.services.work_center_service import follow_machine_name


def test_default_name_follows_the_new_machine():
    # Named after JC 04 by default, moved to JB 06: the queue must show JB 06.
    assert follow_machine_name("JC 04", "WO-1", "JC 04", "JB 06") == "JB 06"
    # No machine at creation -> named by code; a machine assigned later takes over.
    assert follow_machine_name("WO-1", "WO-1", None, "JB 06") == "JB 06"
    # Machine cleared -> back to the code.
    assert follow_machine_name("JC 04", "WO-1", "JC 04", None) == "WO-1"


def test_a_typed_name_is_kept():
    assert follow_machine_name("Rush order", "WO-1", "JC 04", "JB 06") == "Rush order"


def test_moving_a_work_order_renames_it_after_the_new_machine(client, auth_headers, async_db_session):
    """The client's case: a WO cut on JC 04, edited to JB 06 — the Work Queue read the
    name and kept showing JC 04. The edit form sends the old name back unchanged."""
    import uuid
    from app.models.location import Location
    from app.models.routing import WorkCenter

    tag = str(uuid.uuid4())[:8]
    loc = Location(code=f"WH-WV-{tag}", name="Loom Floor")
    jc = WorkCenter(code=f"JC04-{tag}", name=f"JC 04 {tag}", center_type="WEAVING", node_type="MACHINE")
    jb = WorkCenter(code=f"JB06-{tag}", name=f"JB 06 {tag}", center_type="WEAVING", node_type="MACHINE")

    async def _seed():
        async_db_session.add_all([loc, jc, jb])
        await async_db_session.flush()
        return str(loc.id), str(jc.id), str(jb.id)
    loc_id, jc_id, jb_id = client.portal.call(_seed)

    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    client.post("/api/items", json={"code": f"WV-FG-{tag}", "name": "Greige", "uom": "kg"}, headers=auth_headers)
    client.post("/api/boms", json={"code": f"BOM-WV-{tag}", "item_code": f"WV-FG-{tag}", "qty": 1, "lines": []},
                headers=auth_headers)
    bom = next(b for b in client.get("/api/boms", headers=auth_headers).json() if b["code"] == f"BOM-WV-{tag}")
    mo = client.post("/api/manufacturing-orders", json={
        "code": f"MO-WV-{tag}", "bom_id": bom["id"], "location_code": f"WH-WV-{tag}",
        "source_location_code": f"WH-WV-{tag}", "qty": 5,
    }, headers=auth_headers)
    assert mo.status_code == 200, mo.text

    base = {"manufacturing_order_id": mo.json()["id"], "qty": 5,
            "input_location_id": loc_id, "output_location_id": loc_id}
    wo = client.post("/api/work-orders", json={**base, "work_center_id": jc_id}, headers=auth_headers)
    assert wo.status_code == 200, wo.text
    assert wo.json()["name"] == f"JC 04 {tag}"

    moved = client.put(f"/api/work-orders/{wo.json()['id']}",
                       json={**base, "work_center_id": jb_id, "name": f"JC 04 {tag}"}, headers=auth_headers)
    assert moved.status_code == 200, moved.text
    assert moved.json()["name"] == f"JB 06 {tag}"

    # A name someone typed survives a move.
    typed = client.put(f"/api/work-orders/{wo.json()['id']}",
                       json={**base, "work_center_id": jc_id, "name": "Rush order"}, headers=auth_headers)
    assert typed.json()["name"] == "Rush order"
