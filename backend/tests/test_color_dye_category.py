"""A colour is categorised by hand as Celup Elastic or Celup Benang, and the Color
Codes list filters by it, including the not-yet-categorised backlog (NONE)."""
import uuid


def test_color_dye_category_set_and_filtered(client, auth_headers):
    tag = uuid.uuid4().hex[:8]

    def make(suffix, **extra):
        res = client.post("/api/colors", json={"code": f"CAT-{tag}-{suffix}", "name": suffix, **extra}, headers=auth_headers)
        assert res.status_code == 200, res.text
        return res.json()

    elastic = make("E", dye_category="ELASTIC")
    make("Y", dye_category="YARN")
    blank = make("N")
    assert elastic["dye_category"] == "ELASTIC" and blank["dye_category"] is None

    def codes(cat):
        res = client.get("/api/colors", params={"search": f"CAT-{tag}", "dye_category": cat}, headers=auth_headers)
        assert res.status_code == 200, res.text
        return {r["code"] for r in res.json()["items"]}

    assert codes("ELASTIC") == {f"CAT-{tag}-E"}
    assert codes("YARN") == {f"CAT-{tag}-Y"}
    assert codes("NONE") == {f"CAT-{tag}-N"}

    # Categorise the backlog one by one; clearing goes back to NONE.
    assert client.put(f"/api/colors/{blank['id']}", json={"dye_category": "YARN"}, headers=auth_headers).json()["dye_category"] == "YARN"
    assert codes("NONE") == set()
    assert client.put(f"/api/colors/{elastic['id']}", json={"dye_category": None}, headers=auth_headers).json()["dye_category"] is None
    assert codes("NONE") == {f"CAT-{tag}-E"}

    # Only the two categories exist.
    assert client.put(f"/api/colors/{blank['id']}", json={"dye_category": "WOVEN"}, headers=auth_headers).status_code == 422
    assert client.get("/api/colors", params={"dye_category": "WOVEN"}, headers=auth_headers).status_code == 400
