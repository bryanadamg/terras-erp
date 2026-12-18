"""Lot lists search word by word, across size and colour (client: "<item> L ORANGE").

Each word must match the row somewhere, and a word that IS a size name ("L")
matches the size alone — "L" used to be a substring of every "-XL" MO code.
"""
import uuid

from tests.test_quarantine_manual_lot_color import _seed_quarantine_location


def test_lots_and_quarantine_narrow_by_item_size_and_colour(client, auth_headers):
    suffix = uuid.uuid4().hex[:6].upper()
    _seed_quarantine_location("QMAN-LOC")
    loc = next(l["id"] for l in client.get("/api/locations", headers=auth_headers).json() if l["code"] == "QMAN-LOC")
    client.post("/api/uoms", json={"name": "kg"}, headers=auth_headers)
    item = client.post("/api/items", json={"code": f"SW-{suffix}", "name": "Sw", "uom": "kg", "lot_tracked": True},
                       headers=auth_headers).json()
    sizes = {s["name"]: s["id"] for s in client.get("/api/sizes", headers=auth_headers).json()}
    for n in ("L", "XL"):
        if n not in sizes:
            sizes[n] = client.post("/api/sizes", json={"name": n}, headers=auth_headers).json()["id"]
    orange, blue = (client.post("/api/colors", json={"code": f"SW{c}-{suffix}", "name": f"{c}SHADE{suffix}"},
                                headers=auth_headers).json() for c in ("OR", "BL"))
    lots = {}
    for size, color in (("L", orange), ("XL", orange), ("L", blue)):
        r = client.post("/api/batches", json={"item_id": item["id"], "qty": 2, "location_id": loc,
                                              "size_id": sizes[size], "color_id": color["id"]}, headers=auth_headers)
        assert r.status_code == 200, r.text
        lots[(size, color["code"])] = r.json()["batch_number"]

    q = f"{item['code']} l {orange['name']}"
    r = client.get("/api/batches/paginated", params={"search": q}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert [b["batch_number"] for b in r.json()["items"]] == [lots[("L", orange["code"])]]

    r = client.get("/api/quarantine", params={"search": q}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert [g["color_code"] for g in r.json()["items"]] == [orange["code"]]
