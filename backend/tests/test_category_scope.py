"""Role category scope: a top-level pick covers its sub-categories, and scopes what
the role sees as well as what it may change."""
import uuid


def test_level1_scope_covers_children_and_filters_reads(user_factory, client, auth_headers):
    sfx = uuid.uuid4().hex[:6].upper()
    h = auth_headers
    client.post("/api/uoms", json={"name": "kg"}, headers=h)
    root = client.post("/api/categories", json={"name": f"SC-R-{sfx}"}, headers=h).json()
    child = client.post("/api/categories", json={"name": f"SC-C-{sfx}", "parent_id": root["id"]}, headers=h).json()
    other = client.post("/api/categories", json={"name": f"SC-O-{sfx}"}, headers=h).json()
    mine = client.post("/api/items", json={"code": f"SC-M-{sfx}", "name": "mine", "uom": "kg", "category_id": child["id"]}, headers=h).json()
    theirs = client.post("/api/items", json={"code": f"SC-T-{sfx}", "name": "theirs", "uom": "kg", "category_id": other["id"]}, headers=h).json()

    _, sh = user_factory(["item.view", "item.edit", "stock_on_hand.view"], "scoped", allowed_categories=[root["id"]])

    codes = {i["code"] for i in client.get("/api/items", params={"search": sfx}, headers=sh).json()["items"]}
    assert codes == {mine["code"]}

    ok = client.put(f"/api/items/{mine['id']}", json={"name": "mine 2"}, headers=sh)
    assert ok.status_code == 200, ok.text
    denied = client.put(f"/api/items/{theirs['id']}", json={"name": "x"}, headers=sh)
    assert denied.status_code == 403
    # Names the category and where to add it, not a bare "Not authorized".
    assert f"Category 'SC-O-{sfx}' is not in the categories of role" in denied.json()["detail"]
    assert "Settings → Roles →" in denied.json()["detail"]


def test_lot_management_follows_the_category_scope_too(user_factory, client, auth_headers):
    """Lots are limited by the role's item categories as well as its locations:
    other categories' lots drop out of the Lot Management list and refuse actions."""
    sfx = uuid.uuid4().hex[:6].upper()
    h = auth_headers
    client.post("/api/uoms", json={"name": "kg"}, headers=h)
    mine_cat = client.post("/api/categories", json={"name": f"LS-M-{sfx}"}, headers=h).json()
    other_cat = client.post("/api/categories", json={"name": f"LS-O-{sfx}"}, headers=h).json()
    mine = client.post("/api/items", json={"code": f"LS-M-{sfx}", "name": "mine", "uom": "kg", "category_id": mine_cat["id"]}, headers=h).json()
    theirs = client.post("/api/items", json={"code": f"LS-T-{sfx}", "name": "theirs", "uom": "kg", "category_id": other_cat["id"]}, headers=h).json()
    lot_mine = client.post("/api/batches", json={"item_id": mine["id"]}, headers=h).json()
    lot_theirs = client.post("/api/batches", json={"item_id": theirs["id"]}, headers=h).json()

    _, sh = user_factory(["lot.view", "lot.create", "lot.delete"], "lot-scoped", allowed_categories=[mine_cat["id"]])

    listed = {b["id"] for b in client.get("/api/batches/paginated", params={"search": sfx, "size": 50}, headers=sh).json()["items"]}
    assert lot_mine["id"] in listed and lot_theirs["id"] not in listed

    assert client.post("/api/batches", json={"item_id": theirs["id"]}, headers=sh).status_code == 403
    assert client.post("/api/batches", json={"item_id": mine["id"]}, headers=sh).status_code == 200
    assert client.delete(f"/api/batches/{lot_theirs['id']}", headers=sh).status_code == 403
    assert client.delete(f"/api/batches/{lot_mine['id']}", headers=sh).status_code == 200


def test_csv_import_holds_the_category_scope(user_factory, client, auth_headers):
    """A scoped role importing items gets the same wall as creating one: rows in its
    categories go in; another category, or a brand-new one, is refused per row."""
    sfx = uuid.uuid4().hex[:6].upper()
    h = auth_headers
    mine = client.post("/api/categories", json={"name": f"CI-M-{sfx}"}, headers=h).json()
    other = client.post("/api/categories", json={"name": f"CI-O-{sfx}"}, headers=h).json()
    _, sh = user_factory(["item.view", "item.import"], "importer", allowed_categories=[mine["id"]])

    csv = (
        "Code,Name,UOM,Category\n"
        f"CI-1-{sfx},ok,kg,{mine['name']}\n"
        f"CI-2-{sfx},no,kg,{other['name']}\n"
        f"CI-3-{sfx},no,kg,CI-NEW-{sfx}\n"
    )
    r = client.post("/api/items/import", files={"file": ("items.csv", csv, "text/csv")}, headers=sh)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["imported"] == 1, body
    assert len(body["errors"]) == 2 and all("outside your role" in e for e in body["errors"]), body
    names = {c["name"] for c in client.get("/api/categories", headers=h).json()}
    assert f"CI-NEW-{sfx}" not in names
