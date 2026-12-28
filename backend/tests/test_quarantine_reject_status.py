"""Reject is on the quarantine list and holds: only OK releases a lot."""


def test_reject_is_offered_and_does_not_release(client, auth_headers):
    statuses = client.get("/api/quarantine/statuses", headers=auth_headers).json()
    (reject,) = [s for s in statuses if s["value"] == "Reject"]
    assert reject["is_pass"] is False
