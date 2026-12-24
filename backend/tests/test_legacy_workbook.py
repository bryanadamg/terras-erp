"""Legacy migration workbook: what Bryan generates and the client imports (no DB)."""
import io

from openpyxl import Workbook

from app.legacy.workbook import SHEETS, read_workbook, write_workbook

BUNDLE = {
    "partners": [
        {"name": "PT Benang Jaya", "status": "NEW", "legacy_code": "K1", "type": "SUPPLIER", "address": "Jl. 1",
         "phone": "022", "fax": None, "email": "a@b.c", "contact_person": "Budi"},
        {"name": "PT Garment", "status": "NEW", "legacy_code": "K2", "type": "CUSTOMER", "address": None,
         "phone": None, "fax": None, "email": None, "contact_person": None},
    ],
    "items": [
        {"code": "Y1", "name": "NYLON 70D", "uom": "kg", "category": "Raw Material > NYLON TEXTURE RW",
         "lot_tracked": True, "variant_type": None, "legacy_codes": ["Y1"], "status": "NEW"},
        {"code": "CHE1", "name": "LEVELLING", "uom": "kg", "category": "Chemical > Auxiliary",
         "lot_tracked": False, "variant_type": None, "legacy_codes": ["CHE1"], "status": "NEW"},
        {"code": "G1 Greige", "name": "G1 Greige", "uom": "kg", "category": "Greige > Greige Loom",
         "lot_tracked": True, "variant_type": None, "legacy_codes": ["WIP-CBG-G1"], "status": "NEW"},
        {"code": "FG1", "name": "TAPE 1", "uom": "yard", "category": "Finished Goods",
         "lot_tracked": True, "variant_type": "color", "legacy_codes": ["FG1 L", "FG1 XL"], "status": "NEW"},
    ],
    "opening_stock": [
        {"ref": "GM01||Y1|L1", "legacy_item": "Y1", "item_code": "Y1", "size": None, "size_measurement": None,
         "color_code": None, "location_code": "GM01", "qty": 12.5, "uom": "kg", "batch_number": "L1"},
        {"ref": "GG01||WIP-CBG-G1|S1", "legacy_item": "WIP-CBG-G1", "item_code": "G1 Greige", "size": None,
         "size_measurement": None, "color_code": None, "location_code": "GG01", "qty": 4.0, "uom": "kg", "batch_number": "S1"},
    ],
    "colors": [{"code": "10346A-1", "name": "10346A-1", "legacy_code": "0000001388", "status": "NEW"}],
}


def _sheet_bytes(title, header, rows):
    wb = Workbook()
    ws = wb.active
    ws.title = title
    ws.append(header)
    for r in rows:
        ws.append(r)
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_round_trip_keeps_every_field(tmp_path):
    path = tmp_path / "w.xlsx"
    counts = write_workbook(BUNDLE, str(path))
    assert counts == {"Suppliers": 1, "Items - raw": 2, "Opening stock": 1, "Colours": 1, "Combos": 0,
                      "Items - finished goods": 1}
    rows, problems = read_workbook(path.read_bytes())
    assert problems == []
    assert rows["partners"] == [{"name": "PT Benang Jaya", "type": "SUPPLIER", "address": "Jl. 1", "phone": "022",
                                 "fax": None, "email": "a@b.c", "contact_person": "Budi", "legacy_code": "K1", "_row": 2}]
    assert [(r["code"], r["lot_tracked"], r["legacy_codes"], r["_row"]) for r in rows["items_raw"]] == [
        ("Y1", True, ["Y1"], 2), ("CHE1", False, ["CHE1"], 3)]
    assert rows["items_fg"][0]["legacy_codes"] == ["FG1 L", "FG1 XL"] and rows["items_fg"][0]["variant_type"] == "color"
    assert rows["opening_stock"] == [{"item_code": "Y1", "location_code": "GM01", "batch_number": "L1", "qty": 12.5,
                                      "uom": "kg", "size": None, "size_measurement": None, "color_code": None,
                                      "legacy_item": "Y1", "ref": "GM01||Y1|L1", "_row": 2}]
    assert rows["colors"][0]["code"] == "10346A-1"


def test_selection_puts_rows_on_the_right_sheet(tmp_path):
    path = tmp_path / "w.xlsx"
    write_workbook(BUNDLE, str(path))
    rows, _ = read_workbook(path.read_bytes())
    assert [p["name"] for p in rows["partners"]] == ["PT Benang Jaya"]                 # the customer stays out
    assert [i["code"] for i in rows["items_raw"]] == ["Y1", "CHE1"]                    # greige and FG are not raw
    assert [r["item_code"] for r in rows["opening_stock"]] == ["Y1"]                   # greige stock stays out


def test_blank_ref_is_derived_and_duplicates_are_problems():
    header = [h for h, _ in next(s for s in SHEETS if s.title == "Opening stock").columns]
    blank = dict.fromkeys(header, None)
    r1 = {**blank, "Item code": "Y1", "Location code": "GM01", "Lot number": "L1", "Qty": 3}
    r2 = {**blank, "Item code": "Y2", "Location code": "GM01", "Qty": 1, "Legacy ref": "X"}
    r3 = {**blank, "Item code": "Y3", "Location code": "GM01", "Qty": 2, "Legacy ref": "X"}
    data = _sheet_bytes("Opening stock", header, [[r[h] for h in header] for r in (r1, r2, r3)])
    rows, problems = read_workbook(data)
    assert [r["ref"] for r in rows["opening_stock"]] == ["GM01|L1|Y1", "X"]
    assert problems == [{"sheet": "Opening stock", "row": 4, "key": "X", "reason": "Legacy ref X is used twice in this sheet"}]


def test_unreadable_workbook_problems():
    _, problems = read_workbook(b"not an xlsx file")
    assert problems == [{"sheet": None, "row": None, "key": None, "reason": "not an Excel workbook (.xlsx)"}]

    _, problems = read_workbook(_sheet_bytes("Opening stock", ["Item code", "Location code"], [["Y1", "GM01"]]))
    assert problems == [{"sheet": "Opening stock", "row": None, "key": None, "reason": "missing column: Qty"}]

    header = [h for h, _ in next(s for s in SHEETS if s.title == "Opening stock").columns]
    row = dict.fromkeys(header, None) | {"Item code": "Y1", "Location code": "GM01", "Qty": "abc"}
    rows, problems = read_workbook(_sheet_bytes("Opening stock", header, [[row[h] for h in header]]))
    assert rows["opening_stock"] == []
    assert problems == [{"sheet": "Opening stock", "row": 2, "key": "GM01||Y1", "reason": "Qty must be a number"}]

    supplier_header = [h for h, _ in SHEETS[0].columns]
    rows, problems = read_workbook(_sheet_bytes("Suppliers", supplier_header, [[None, "SUPPLIER"] + [None] * 6]))
    assert problems == [{"sheet": "Suppliers", "row": 2, "key": None, "reason": "Name is required"}]
