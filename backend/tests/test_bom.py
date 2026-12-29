def test_create_bom_and_integrity(client, auth_headers):
    # 1. Create Items
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    
    # Finished Good
    fg = client.post("/api/items", json={
        "code": "FG-001", "name": "Finished Good", "uom": "pcs", "category": "Product"
    }, headers=auth_headers).json()
    
    # Component
    comp = client.post("/api/items", json={
        "code": "RM-001", "name": "Raw Material", "uom": "pcs", "category": "Material"
    }, headers=auth_headers).json()

    # 2. Create BOM
    bom_payload = {
        "code": "BOM-FG-001",
        "description": "Test Recipe",
        "item_code": "FG-001",
        "qty": 1.0,
        "lines": [
            {
                "item_code": "RM-001",
                "qty": 2.0,
                "percentage": 100.0,
                "attribute_value_ids": []
            }
        ]
    }
    bom_res = client.post("/api/boms", json=bom_payload, headers=auth_headers)
    assert bom_res.status_code == 200
    bom_id = bom_res.json()["id"]

    # 3. Try to Delete Component (Should Fail)
    del_res = client.delete(f"/api/items/{comp['id']}", headers=auth_headers)
    assert del_res.status_code == 400
    assert "used by 1 BOM materials" in del_res.json()["detail"]

    # 4. Delete BOM
    del_bom_res = client.delete(f"/api/boms/{bom_id}", headers=auth_headers)
    assert del_bom_res.status_code == 200

    # 5. Now Component can be deleted
    del_res_2 = client.delete(f"/api/items/{comp['id']}", headers=auth_headers)
    assert del_res_2.status_code == 200

def test_nested_bom_structure(client, auth_headers):
    # Setup: Level 1 (Raw) -> Level 2 (Sub) -> Level 3 (Final)
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    
    # 1. Create items
    raw = client.post("/api/items", json={"code": "RAW", "name": "Raw", "uom": "pcs"}, headers=auth_headers).json()
    sub = client.post("/api/items", json={"code": "SUB", "name": "Sub", "uom": "pcs"}, headers=auth_headers).json()
    fin = client.post("/api/items", json={"code": "FIN", "name": "Final", "uom": "pcs"}, headers=auth_headers).json()

    # 2. Create sub-BOM (SUB is made of RAW)
    client.post("/api/boms", json={
        "code": "BOM-SUB", "item_code": "SUB", "qty": 1,
        "lines": [{"item_code": "RAW", "qty": 5, "percentage": 100.0}]
    }, headers=auth_headers)

    # 3. Create final-BOM (FIN is made of SUB)
    client.post("/api/boms", json={
        "code": "BOM-FIN", "item_code": "FIN", "qty": 1,
        "lines": [{"item_code": "SUB", "qty": 2, "percentage": 100.0}]
    }, headers=auth_headers)

    # 4. Verify Tree in List
    res = client.get("/api/boms", headers=auth_headers)
    boms = res.json()
    fin_bom = next(b for b in boms if b["code"] == "BOM-FIN")
    assert fin_bom["lines"][0]["item_id"] == sub["id"]



def test_bom_search_finds_finished_goods_using_raw_material(client, auth_headers):
    # YARN -> BEAM -> GREIGE: searching the yarn (code or name) with root_only
    # must reach the finished good two levels up, not just the beam.
    client.post("/api/uoms", json={"name": "pcs"}, headers=auth_headers)
    for code, name in [("WU-YARN", "Wherused Polyester Yarn"), ("WU-BEAM", "Beam"), ("WU-GRG", "Greige"), ("WU-OTHER", "Other")]:
        client.post("/api/items", json={"code": code, "name": name, "uom": "pcs"}, headers=auth_headers)
    for bom, item, line in [("BOM-WU-BEAM", "WU-BEAM", "WU-YARN"), ("BOM-WU-GRG", "WU-GRG", "WU-BEAM"), ("BOM-WU-OTHER", "WU-OTHER", "WU-BEAM")]:
        res = client.post("/api/boms", json={"code": bom, "item_code": item, "qty": 1,
                                             "lines": [{"item_code": line, "qty": 1, "percentage": 100.0}]}, headers=auth_headers)
        assert res.status_code == 200, res.text

    def codes(search, root_only):
        res = client.get("/api/boms/summary", params={"search": search, "root_only": root_only}, headers=auth_headers)
        assert res.status_code == 200, res.text
        return {b["code"] for b in res.json()["items"]}

    assert codes("WU-YARN", False) == {"BOM-WU-BEAM", "BOM-WU-GRG", "BOM-WU-OTHER"}
    assert codes("WU-YARN", True) == {"BOM-WU-GRG", "BOM-WU-OTHER"}
    assert codes("Wherused Polyester", True) == {"BOM-WU-GRG", "BOM-WU-OTHER"}


def test_deleting_a_bom_names_the_order_using_it_and_keeps_used_sub_boms(client, auth_headers):
    """The refusal says which orders hold the recipe, and a parent nobody has produced
    can go even though its sub-assembly is already on an order."""
    import uuid
    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    for code in ("RAW", "BASE", "TOP"):
        r = client.post("/api/items", json={"code": f"{code}-{tag}", "name": f"{code} {tag}", "uom": "kg"}, headers=auth_headers)
        assert r.status_code == 200, r.text

    def bom(code, item, comp):
        r = client.post("/api/boms", json={
            "code": f"{code}-{tag}", "item_code": f"{item}-{tag}", "qty": 1,
            "lines": [{"item_code": f"{comp}-{tag}", "qty": 1, "percentage": 100.0}],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        return r.json()["id"]

    base, spare = bom("B-BASE", "BASE", "RAW"), bom("B-SPARE", "BASE", "RAW")
    top = bom("B-TOP", "TOP", "BASE")
    pr = client.post("/api/production-runs", json={
        "code": f"PR-{tag}", "bom_entries": [{"bom_id": base, "total_qty": 5.0}],
    }, headers=auth_headers)
    assert pr.status_code == 200, pr.text

    refused = client.delete(f"/api/boms/{base}", headers=auth_headers)
    assert refused.status_code == 400
    assert f"B-BASE-{tag}" in refused.json()["detail"] and f"PR-{tag}" in refused.json()["detail"]

    gone = client.delete(f"/api/boms/{top}", headers=auth_headers)
    assert gone.status_code == 200, gone.text
    assert client.get(f"/api/boms/{top}/tree", headers=auth_headers).status_code == 404
    for kept in (base, spare):
        assert client.get(f"/api/boms/{kept}/tree", headers=auth_headers).status_code == 200


def test_bom_usage_plan_and_archive(client, auth_headers):
    """The panel's plan says what DELETE then does, and an archived BOM leaves every
    picker and the explosion while its orders keep it."""
    import uuid
    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    for code in ("RAW", "BASE", "TOP", "OTHER"):
        r = client.post("/api/items", json={"code": f"{code}-{tag}", "name": f"{code} {tag}", "uom": "kg"}, headers=auth_headers)
        assert r.status_code == 200, r.text

    def bom(code, item, comp):
        r = client.post("/api/boms", json={
            "code": f"{code}-{tag}", "item_code": f"{item}-{tag}", "qty": 1,
            "lines": [{"item_code": f"{comp}-{tag}", "qty": 1, "percentage": 100.0}],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        return r.json()["id"], r.json()["item_id"]

    def usage(bom_id):
        r = client.get(f"/api/boms/{bom_id}/usage", headers=auth_headers)
        assert r.status_code == 200, r.text
        return r.json()

    def run(code, bom_id):
        r = client.post("/api/production-runs", json={
            "code": f"{code}-{tag}", "bom_entries": [{"bom_id": bom_id, "total_qty": 5.0, "force_create": True}],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        mos = r.json()["manufacturing_orders"]
        assert bom_id in {m["bom_id"] for m in mos}
        return mos

    base, base_item = bom("B-BASE", "BASE", "RAW")
    top, _ = bom("B-TOP", "TOP", "BASE")

    # Nothing has used either yet: deleting the top would take the base with it.
    plan = usage(top)
    assert plan["orders"] == [] and plan["deleted_sub_boms"] == [f"B-BASE-{tag}"]
    # A second parent makes the base shared, so it would stay.
    other, _ = bom("B-OTHER", "OTHER", "BASE")
    plan = usage(top)
    assert plan["deleted_sub_boms"] == [] and plan["kept_sub_boms"] == [f"B-BASE-{tag}"]
    assert usage(base)["parent_boms"] == [f"B-OTHER-{tag}", f"B-TOP-{tag}"]

    run("PRA", top)
    plan = usage(top)
    assert {"kind": "PR", "code": f"PRA-{tag}", "status": "PENDING"} in plan["orders"]
    assert client.delete(f"/api/boms/{top}", headers=auth_headers).status_code == 400

    # Archive the base: only `active` changes.
    r = client.put(f"/api/boms/{base}", json={"active": False}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["active"] is False and len(r.json()["lines"]) == 1

    def listed(path, **params):
        rows = client.get(path, params=params, headers=auth_headers).json()
        return {b["id"] for b in (rows["items"] if isinstance(rows, dict) else rows)}

    assert base not in listed("/api/boms", item_ids=base_item, active="true")
    assert base in listed("/api/boms", item_ids=base_item)  # its orders still resolve it
    assert base not in listed("/api/boms/summary", search=f"B-BASE-{tag}", active="true")
    assert base in listed("/api/boms/summary", search=f"B-BASE-{tag}", active="false")
    found = client.post("/api/boms/lookup-by-items", json={"item_codes": [f"BASE-{tag}"]}, headers=auth_headers)
    assert found.json()["matches"] == []
    tree = client.get(f"/api/boms/{top}/tree", headers=auth_headers).json()
    assert tree["lines"][0]["sub_bom"] is None

    # A new run no longer makes the base; restoring brings it back.
    assert base not in {m["bom_id"] for m in run("PRB", other)}
    client.put(f"/api/boms/{base}", json={"active": True}, headers=auth_headers)
    assert base in {m["bom_id"] for m in run("PRC", other)}


def test_child_bom_saved_for_one_parent_only(client, auth_headers):
    """Two parents share a child recipe; one of them gets its own copy. The designer tree,
    `used_by` and the orders all have to agree on which parent uses which recipe."""
    import uuid
    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    for code in ("RAW", "BOBIN", "YARN", "TOPA", "TOPB"):
        r = client.post("/api/items", json={"code": f"{code}-{tag}", "name": f"{code} {tag}", "uom": "kg"}, headers=auth_headers)
        assert r.status_code == 200, r.text

    def line(item, **extra):
        return {"item_code": f"{item}-{tag}", "qty": 1, "percentage": 100.0, **extra}

    def bom(code, item, *lines):
        r = client.post("/api/boms", json={
            "code": f"{code}-{tag}", "item_code": f"{item}-{tag}", "qty": 1, "lines": list(lines),
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        return r.json()["id"]

    def child_in_tree(top):
        return client.get(f"/api/boms/{top}/tree", headers=auth_headers).json()["lines"][0]["sub_bom"]["id"]

    def children_ordered(code, top):
        r = client.post("/api/production-runs", json={
            "code": f"{code}-{tag}", "bom_entries": [{"bom_id": top, "total_qty": 5.0, "force_create": True}],
        }, headers=auth_headers)
        assert r.status_code == 200, r.text
        return {m["bom_id"] for m in r.json()["manufacturing_orders"]} - {top}

    def used_by():
        r = client.post("/api/boms/lookup-by-items", json={"item_codes": [f"YARN-{tag}"]}, headers=auth_headers)
        return {m["bom_id"]: [p["code"] for p in m["used_by"]] for m in r.json()["matches"]}

    standard = bom("B-YARN1", "YARN", line("RAW"))
    copy = bom("B-YARN2", "YARN", line("BOBIN"))
    top_a, top_b = bom("B-TOPA", "TOPA", line("YARN")), bom("B-TOPB", "TOPB", line("YARN"))

    # A newer recipe nobody pinned is not used, and the tree must not show it as if it were.
    assert child_in_tree(top_a) == standard
    assert used_by() == {standard: [f"B-TOPA-{tag}", f"B-TOPB-{tag}"], copy: []}

    # Pinning a BOM of another item is refused and leaves the recipe alone.
    refused = client.put(f"/api/boms/{top_a}", json={"lines": [line("YARN", sub_bom_id=top_b)]}, headers=auth_headers)
    assert refused.status_code == 422, refused.text

    r = client.put(f"/api/boms/{top_a}", json={"lines": [line("YARN", sub_bom_id=copy)]}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["lines"][0]["sub_bom_id"] == copy   # the response shows the saved lines
    assert (child_in_tree(top_a), child_in_tree(top_b)) == (copy, standard)
    assert used_by() == {standard: [f"B-TOPB-{tag}"], copy: [f"B-TOPA-{tag}"]}
    assert children_ordered("PRA", top_a) == {copy}
    assert children_ordered("PRB", top_b) == {standard}

    # The ad-hoc nested order takes the other explosion path.
    r = client.post("/api/manufacturing-orders", json={
        "code": f"MOA-{tag}", "bom_id": top_a, "qty": 500, "create_nested": True,
    }, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert [c["bom_id"] for c in r.json()["child_mos"]] == [copy]

    # The list says which recipe a parent without its own gets, and that can be moved.
    def roles():
        rows = client.get("/api/boms/summary", params={"search": tag, "root_only": False}, headers=auth_headers).json()["items"]
        return {b["id"]: b["recipe_role"] for b in rows if b["recipe_role"]}

    def set_default(bom_id):
        return client.post(f"/api/boms/{bom_id}/set-default", headers=auth_headers)

    assert roles() == {standard: "default", copy: "alternate"}
    assert set_default(copy).json()["previous"] == f"B-YARN1-{tag}"
    assert roles() == {standard: "alternate", copy: "default"}
    assert child_in_tree(top_b) == copy
    assert children_ordered("PRC", top_b) == {copy}
    assert set_default(standard).status_code == 200
    assert roles() == {standard: "default", copy: "alternate"} and child_in_tree(top_b) == standard

    # A recipe that uses its own item (a second process on the same yarn) can't be it.
    rework = bom("B-YARN3", "YARN", line("YARN"))
    refused = set_default(rework)
    assert refused.status_code == 400 and "never end" in refused.json()["detail"]
    assert child_in_tree(top_b) == standard

    # An archived copy leaves new orders: the parent goes back to the standard recipe.
    assert client.put(f"/api/boms/{copy}", json={"active": False}, headers=auth_headers).status_code == 200
    assert child_in_tree(top_a) == standard


def test_bom_update_audit_shows_the_recipe_change(client, auth_headers, async_db_session):
    import uuid
    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    for code in ("OLD", "NEW", "FIN"):
        client.post("/api/items", json={"code": f"{code}-{tag}", "name": f"{code} {tag}", "uom": "kg"}, headers=auth_headers)
    lines = lambda item: [{"item_code": f"{item}-{tag}", "qty": 1, "percentage": 100.0}]
    bom_id = client.post("/api/boms", json={
        "code": f"B-{tag}", "item_code": f"FIN-{tag}", "qty": 1, "lines": lines("OLD"),
    }, headers=auth_headers).json()["id"]

    async def last_changes():
        from sqlalchemy import select
        from app.models.audit import AuditLog
        return (await async_db_session.execute(
            select(AuditLog.changes).where(AuditLog.entity_id == bom_id, AuditLog.action == "UPDATE")
        )).scalar_one()

    r = client.put(f"/api/boms/{bom_id}", json={"qty": 3, "lines": lines("NEW")}, headers=auth_headers)
    assert r.status_code == 200 and [l["item_code"] for l in r.json()["lines"]] == [f"NEW-{tag}"]
    changes = client.portal.call(last_changes)
    assert set(changes) == {"qty", "lines"}
    assert [[l["item_code"] for l in side] for side in changes["lines"]] == [[f"OLD-{tag}"], [f"NEW-{tag}"]]


def test_second_beam_recipe_leaves_the_items_warp_ends_alone(client, auth_headers):
    """Beam BOM qty is copied to item.ends, but only from the recipe orders use by default."""
    import uuid
    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    beam = client.post("/api/categories", json={"name": "Beam"}, headers=auth_headers).json()["id"]
    client.post("/api/items", json={"code": f"Y-{tag}", "name": f"Y {tag}", "uom": "kg"}, headers=auth_headers)
    client.post("/api/items", json={"code": f"BM-{tag}", "name": f"BM {tag}", "uom": "kg", "category_id": beam}, headers=auth_headers)
    lines = [{"item_code": f"Y-{tag}", "qty": 1, "percentage": 100.0}]
    top = client.post("/api/boms", json={"code": f"T-{tag}", "item_code": f"Y-{tag}", "qty": 1,
                                         "lines": [{**lines[0], "item_code": f"BM-{tag}"}]}, headers=auth_headers).json()["id"]

    def save(code, qty):
        r = client.post("/api/boms", json={"code": f"{code}-{tag}", "item_code": f"BM-{tag}", "qty": qty, "lines": lines}, headers=auth_headers)
        assert r.status_code == 200, r.text

    def ends():
        return client.get(f"/api/boms/{top}/tree", headers=auth_headers).json()["lines"][0]["item_ends"]

    save("B1", 142)
    assert ends() == 142
    save("B2", 90)
    assert ends() == 142


def test_bom_edits_are_saved_or_refused_never_dropped(client, auth_headers):
    """A new code, an emptied recipe and a removed size used to be ignored with a 200."""
    import uuid
    tag = uuid.uuid4().hex[:8]
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    for code in ("RAW", "FIN"):
        client.post("/api/items", json={"code": f"{code}-{tag}", "name": f"{code} {tag}", "uom": "kg"}, headers=auth_headers)
    size_a, size_b = client.get("/api/sizes", headers=auth_headers).json()[:2]

    def parts(*pcts):
        return [{"item_code": f"RAW-{tag}", "qty": 1, "percentage": p} for p in pcts]

    def create(code, lines, **extra):
        return client.post("/api/boms", json={"code": f"{code}-{tag}", "item_code": f"FIN-{tag}", "qty": 1, "lines": lines, **extra}, headers=auth_headers)

    def put(**body):
        return client.put(f"/api/boms/{bom['id']}", json=body, headers=auth_headers)

    # Equal parts can't reach 100.00 with two decimals; a real shortfall is still refused.
    assert create("THIRDS", parts(33.33, 33.33, 33.33)).status_code == 200
    assert create("SEVENTHS", parts(*[14.29] * 7)).status_code == 200
    assert create("SHORT", parts(33.33, 33.33, 33.3)).status_code == 422

    bom = create("OLD", parts(100), sizes=[
        {"size_id": size_a["id"], "target_measurement": 60}, {"size_id": size_b["id"], "target_measurement": 70},
    ]).json()

    assert put(code=f"  NEW-{tag} ").json()["code"] == f"NEW-{tag}"
    assert put(code=f"NEW-{tag}", qty=2).status_code == 200      # its own code isn't "taken"
    taken = put(code=f"THIRDS-{tag}")
    assert taken.status_code == 400 and "already exists" in taken.json()["detail"]
    assert put(code=" ").status_code == 400

    used = next(s["id"] for s in bom["sizes"] if s["size_id"] == size_a["id"])
    run = client.post("/api/production-runs", json={"code": f"PR-{tag}", "bom_entries": [
        {"bom_id": bom["id"], "sizes": [{"bom_size_id": used, "qty": 5.0}]},
    ]}, headers=auth_headers)
    assert run.status_code == 200, run.text
    refused = put(qty=9, sizes=[{"size_id": size_b["id"], "target_measurement": 70}])
    assert refused.status_code == 400 and f"PR-{tag}" in refused.json()["detail"]
    r = put(sizes=[{"size_id": size_a["id"], "target_measurement": 61}, {"size_id": size_b["id"]}])
    assert r.status_code == 200, r.text
    assert (r.json()["qty"], [s["size_id"] for s in r.json()["sizes"]]) == (2, [size_a["id"]])

    emptied = put(lines=[], operations=[])
    assert emptied.status_code == 200 and emptied.json()["lines"] == []
