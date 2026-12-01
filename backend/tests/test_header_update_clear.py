"""Clearing an optional BOM / dye recipe header field saves as cleared.

The update loops skipped every null, so un-setting a BOM's Machine or a recipe's
liquor ratio silently kept the old value — the same bug 006dc310 fixed for items.
"""
import uuid

from tests.test_dye_recipe_lookup import _recipe


def test_bom_spec_can_be_cleared(client, auth_headers):
    tag = uuid.uuid4().hex[:6].upper()
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    client.post("/api/items", json={"code": f"CLR-FG-{tag}", "name": "Clr", "uom": "kg"}, headers=auth_headers)
    bom = client.post("/api/boms", json={
        "code": f"BOM-CLR-{tag}", "item_code": f"CLR-FG-{tag}", "qty": 1, "lines": [],
        "description": "keep me", "sisir_no": 46, "pemakaian_obat": "SETTING 130",
    }, headers=auth_headers)
    assert bom.status_code == 200, bom.text

    r = client.put(f"/api/boms/{bom.json()['id']}", json={"sisir_no": None, "pemakaian_obat": None},
                   headers=auth_headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["sisir_no"] is None and not body["pemakaian_obat"]
    assert body["description"] == "keep me"  # not sent -> untouched


def test_recipe_liquor_ratio_can_be_cleared(client, auth_headers):
    rec = _recipe(client, auth_headers, uuid.uuid4().hex[:6].upper(), "C")
    set_ = client.put(f"/api/dye-recipes/{rec['id']}", json={"liquor_ratio": 10}, headers=auth_headers)
    assert set_.status_code == 200, set_.text
    assert set_.json()["liquor_ratio"] == 10

    r = client.put(f"/api/dye-recipes/{rec['id']}", json={"liquor_ratio": None}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["liquor_ratio"] is None
    assert r.json()["name"] == rec["name"]  # not sent -> untouched
