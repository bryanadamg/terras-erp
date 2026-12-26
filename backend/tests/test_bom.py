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
    assert "still referenced" in del_res.json()["detail"]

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
