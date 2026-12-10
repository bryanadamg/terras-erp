"""A role holding only a page's own permission can make every read that page does.

Same bug as the pick list (sales order lines) and Dyeing Orders (work order list):
the page opened, a shared read behind it demanded another module's view, and the
screen came up silently empty. Anything but 403 means the gate let the call in.
"""
import pytest

# Fixed, not uuid4(): xdist workers must collect identical test ids.
X = "00000000-0000-4000-8000-000000000000"
CASES = [
    # Pack dialog / Kartu Packing / New Packing Order lot lists
    ("packing_order.log", f"/api/batches?limit=1"),
    ("packing_order.view", f"/api/batches?limit=1"),
    ("packing_order.create", f"/api/batches?limit=1"),
    # New Packing Order's sales order picker
    ("packing_order.create", "/api/sales-orders?limit=1"),
    ("packing_order.create", f"/api/sales-orders/{X}"),
    # Weaving Monitor machine panel: mounted beams
    ("weaving_monitor.view", f"/api/work-centers/{X}/beam-mounts"),
    # Expanded MO: components' In Stock
    ("manufacturing_order.view", f"/api/stock/balance?item_ids={X}&lean=true"),
    ("production_run.view", f"/api/stock/balance?item_ids={X}&lean=true"),
    # Lots page: reprint a GRG/BM lot as its bag/beam card
    ("lot.print_label", f"/api/manufacturing-orders/{X}"),
    # Sales order line / MO colour: pending lab-dip shades
    ("sales_order.create", f"/api/lab-dips/pending-variants?item_id={X}"),
    ("manufacturing_order.edit", f"/api/lab-dips/pending-variants?item_id={X}"),
]


@pytest.mark.parametrize("perm,url", CASES)
def test_page_permission_reaches_its_reads(user_factory, client, perm, url):
    _, headers = user_factory([perm], perm.replace(".", "-"))
    res = client.get(url, headers=headers)
    assert res.status_code != 403, f"{perm} -> {url}: {res.text}"
