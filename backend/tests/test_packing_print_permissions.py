"""Kartu Packing and carton labels have their own print permissions, like the
Surat Jalan: viewing a packing order no longer stamps it printed. A 404 on a
random id means the permission gate let the call through."""
import uuid


def test_packing_prints_need_their_own_grant(user_factory, client):
    po = uuid.uuid4()
    _, viewer = user_factory(["packing_order.view", "packing_order.log"], "packer")
    _, carder = user_factory(["packing_order.print_card"], "carder")
    _, labeller = user_factory(["packing_order.print_label"], "labeller")
    _, lots = user_factory(["lot.print_label"], "lot-labeller")

    card, labels = f"/api/packing/{po}/card-printed", f"/api/packing/{po}/labels-printed"
    assert client.post(card, headers=viewer).status_code == 403
    assert client.post(labels, json=[], headers=viewer).status_code == 403
    assert client.post(card, headers=carder).status_code == 404
    assert client.post(labels, json=[], headers=carder).status_code == 403
    assert client.post(labels, json=[], headers=labeller).status_code == 404
    assert client.post(labels, json=[], headers=lots).status_code == 404
