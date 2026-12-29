import uuid
from datetime import date, datetime, timezone

import pytest
from sqlalchemy import update

from app.core.plant_day import plant_today
from app.models.lab_dip import LabDipItemEvent, LabDipRequest
from app.models.sample import SampleColorEvent, SampleRequest


def test_early_shift_is_already_the_new_day():
    assert plant_today(datetime(2026, 12, 28, 16, 59, tzinfo=timezone.utc)) == date(2026, 12, 28)
    assert plant_today(datetime(2026, 12, 28, 17, 0, tzinfo=timezone.utc)) == date(2026, 12, 29)


@pytest.mark.parametrize("url", ["/api/lab-dips", "/api/samples"])
def test_filters_reports_and_codes_use_jakarta_days(url, client, auth_headers, async_db_session, monkeypatch):
    """18:00 UTC on 31 Dec is 01:00 on 1 Jan at the mill, so it is January's work."""
    monkeypatch.setattr("app.api.lab_dips.plant_today", lambda: date(2041, 1, 1))
    monkeypatch.setattr("app.api.samples.plant_today", lambda: date(2041, 1, 1))
    lab = "lab" in url
    if lab:
        item = client.post("/api/items", json={"code": f"PD-{uuid.uuid4().hex[:6]}", "name": "x", "uom": "KG"},
                           headers=auth_headers).json()["id"]
        body = {"kind": "FG", "items": [{"item_id": item, "order": 0}]}
    else:
        body = {"colors": [{"name": "HIJAU", "is_repeat": False, "order": 0}]}
    res = client.post(url, json=body, headers=auth_headers)
    assert res.status_code == 200, res.text
    req = res.json()
    assert "-2041-" in req["code"]
    request_id = uuid.UUID(req["id"])

    async def _stamp():
        at = datetime(2040, 12, 31, 18, 0)
        if lab:
            header, event, link = LabDipRequest, LabDipItemEvent, {
                "lab_dip_request_id": request_id, "lab_dip_item_id": uuid.UUID(req["items"][0]["id"])}
        else:
            header, event, link = SampleRequest, SampleColorEvent, {
                "sample_request_id": request_id, "sample_color_id": uuid.UUID(req["colors"][0]["id"])}
        await async_db_session.execute(update(header).where(header.id == request_id).values(created_at=at))
        async_db_session.add(event(event="APPROVED", created_at=at, **link))
        await async_db_session.flush()
    client.portal.call(_stamp)

    def listed(day):
        r = client.get(url, params={"created_from": day, "created_to": day}, headers=auth_headers)
        assert r.status_code == 200, r.text
        return [x["code"] for x in r.json()["items"]]

    def months(day):
        r = client.get(f"{url}/report", params={"date_from": day, "date_to": day, "group_by": "month"}, headers=auth_headers)
        assert r.status_code == 200, r.text
        return [g["label"] for g in r.json()["groups"]]

    assert listed("2040-12-31") == [] and listed("2041-01-01") == [req["code"]]
    assert months("2040-12-31") == [] and months("2041-01-01") == ["2041-01"]
