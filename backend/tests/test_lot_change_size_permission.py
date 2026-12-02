"""Changing a lot's size is its own permission, no longer QC Reject's."""
import uuid


def test_change_size_needs_lot_change_size(user_factory, client):
    _, qc = user_factory(["lot.qc_reject", "lot.view"], "qc")
    _, sizer = user_factory(["lot.change_size"], "sizer")
    missing = uuid.uuid4()
    body = {"size_id": None}

    assert client.post(f"/api/batches/{missing}/size", json=body, headers=qc).status_code == 403
    # Past the gate: the lot simply does not exist.
    assert client.post(f"/api/batches/{missing}/size", json=body, headers=sizer).status_code == 404
