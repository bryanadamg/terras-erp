"""Purchase report amounts are all pre-VAT, from the full entered price.

A VAT-inclusive PO's price carries the VAT; summed raw beside plain POs the report
total mixed gross and net. qty x the 2-decimal net unit price also drifted.
"""
from app.api.purchase import _net_amount


def test_inclusive_price_backs_the_vat_out_of_the_line_total():
    # 3 x 5.000 incl. 11% VAT = 15.000 gross -> 13.513,51 net (not 3 x 4.504,50 = 13.513,50)
    assert _net_amount(3, 5000, 11, True) == 13513.51


def test_plain_price_is_already_net():
    assert _net_amount(3, 5000, 11, False) == 15000
    assert _net_amount(3, 5000, None, True) == 15000
    assert _net_amount(3, None, 11, True) is None
