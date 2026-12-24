"""The legacy migration workbook: Bryan writes it from the newest legacy backup, the
client reviews and edits it, then imports the sheets they choose from Settings →
Data Import.

    docker compose exec -T api python -m app.legacy.workbook <bundle_dir> <out.xlsx>

(Runs in the api container: openpyxl isn't on the laptop's Python.)
"""
from __future__ import annotations

import io
import json
import os
import sys
from dataclasses import dataclass

from openpyxl import Workbook, load_workbook
from openpyxl.comments import Comment
from openpyxl.styles import Font, PatternFill


@dataclass(frozen=True)
class SheetSpec:
    title: str
    key: str                              # rows_by_key / bundle key
    columns: tuple                        # (header, field) in sheet order
    required: tuple                       # headers that must exist and be filled
    key_field: str                        # field that names a row in problem reports


_ITEM_COLUMNS = (("Code", "code"), ("Name", "name"), ("Unit", "uom"), ("Category", "category"),
                 ("Lot tracked", "lot_tracked"), ("Variant type", "variant_type"), ("Legacy codes", "legacy_codes"))

SHEETS = [
    SheetSpec("Suppliers", "partners",
              (("Name", "name"), ("Type", "type"), ("Address", "address"), ("Phone", "phone"), ("Fax", "fax"),
               ("Email", "email"), ("Contact", "contact_person"), ("Legacy code", "legacy_code")),
              ("Name",), "name"),
    SheetSpec("Items - raw", "items_raw", _ITEM_COLUMNS, ("Code", "Name", "Unit", "Category"), "code"),
    SheetSpec("Opening stock", "opening_stock",
              (("Item code", "item_code"), ("Location code", "location_code"), ("Lot number", "batch_number"),
               ("Qty", "qty"), ("Unit", "uom"), ("Size", "size"), ("Size measurement", "size_measurement"),
               ("Colour", "color_code"), ("Legacy item", "legacy_item"), ("Legacy ref", "ref")),
              ("Item code", "Location code", "Qty"), "ref"),
    # Color variant: the product `Colors` variant value the shade is produced as
    # (Color.variant_attribute_value_id), named as it reads under Item Attributes.
    SheetSpec("Colours", "colors", (("Code", "code"), ("Name", "name"), ("Color variant", "variant"),
                                    ("Legacy code", "legacy_code")),
              ("Code", "Name"), "code"),
    # Client-filled only: the legacy bundle has no combos.
    SheetSpec("Combos", "combos", (("Code", "code"), ("Name", "name"), ("Description", "description")),
              ("Code", "Name"), "code"),
    # Weight/unit + its unit (g/y, gsm, ...): what the item form's Weight section holds.
    SheetSpec("Items - finished goods", "items_fg",
              _ITEM_COLUMNS + (("Weight/unit", "weight_per_unit"), ("Weight unit", "weight_unit")),
              ("Code", "Name", "Unit", "Category"), "code"),
]

# What to type in each column: the template's Guide sheet, the header-cell comments
# and the Data Import screen's tooltips. (sheet, header) wins over header alone.
NOTES = {
    "Code": "Unique code. A code that already exists is left unchanged.",
    "Name": "Display name.",
    ("Suppliers", "Name"): "Partner name. A name that already exists is left unchanged.",
    ("Combos", "Name"): "Name the combo shows as on BOMs and orders. Each combo needs its own name.",
    "Description": "Optional.",
    "Type": "SUPPLIER or CUSTOMER. Empty means SUPPLIER.",
    "Address": "Optional.", "Phone": "Optional.", "Fax": "Optional.", "Email": "Optional.",
    "Contact": "Contact person name. Optional.",
    "Unit": "Unit code as on the Units page, e.g. kg, m, pcs.",
    ("Opening stock", "Unit"): "For reference only: Qty is read in the item's own unit.",
    "Category": 'Full category path as on the Categories page, e.g. "Raw Material > Yarn".',
    "Lot tracked": "Yes or No. Empty means No.",
    "Variant type": "Empty, color or combo.",
    "Legacy codes": "Old-system codes, comma separated.",
    "Legacy code": "Old-system code, for reference.",
    "Weight/unit": "Number, more than 0.",
    "Weight unit": "g/y, gsm, g/m² or oz/yd². Empty means g/y when Weight/unit is filled.",
    "Item code": "Code of an item that exists, or one on an Items sheet of this workbook.",
    "Location code": "Location code as on the Locations page.",
    "Lot number": "Lot / batch number, for lot-tracked items.",
    "Qty": "Number, more than 0.",
    "Size": "Size name, e.g. L.",
    "Size measurement": "Number.",
    "Colour": "Colour code that exists, or one on the Colours sheet.",
    "Legacy item": "Old-system item code. Empty means Item code.",
    "Legacy ref": "Unique per row. Empty is generated from location, lot and item.",
    "Color variant": "Value of the Colors attribute under Item Attributes the shade is produced as; a new one is created there if missing.",
}


def note(title: str, header: str) -> str:
    return NOTES.get((title, header)) or NOTES.get(header, "")


def spec_json() -> list[dict]:
    return [{"title": s.title, "columns": [{"header": h, "required": h in s.required, "note": note(s.title, h)}
                                           for h, _ in s.columns]} for s in SHEETS]


RAW_CATEGORIES = ("Raw Material", "Chemical", "Dye")
FG_CATEGORIES = ("Finished Goods",)


def _under(path, tops) -> bool:
    path = path or ""
    return any(path == t or path.startswith(t + " > ") for t in tops)


def _select(bundle: dict) -> dict[str, list]:
    """Which transform rows go on which sheet."""
    items = bundle.get("items", [])
    cat = {i["code"]: i.get("category") for i in items}
    return {
        "partners": [p for p in bundle.get("partners", []) if p.get("type") == "SUPPLIER"],
        "items_raw": [i for i in items if _under(i.get("category"), RAW_CATEGORIES)],
        "opening_stock": [r for r in bundle.get("opening_stock", [])
                          if _under(cat.get(r["item_code"]), ("Raw Material",))],
        "colors": list(bundle.get("colors", [])),
        "combos": list(bundle.get("combos", [])),
        "items_fg": [i for i in items if _under(i.get("category"), FG_CATEGORIES)],
    }


def _cell(field: str, value):
    if field == "lot_tracked":
        return "Yes" if value else "No"
    if field == "legacy_codes":
        return ", ".join(value or [])
    return value


REQUIRED_FILL = PatternFill("solid", fgColor="FFF2CC")


def write_workbook(bundle: dict, path, *, guide: bool = False) -> dict[str, int]:
    """`path` may be a file-like. `guide` adds a first sheet explaining every column
    (the empty template); Data Import ignores sheets it doesn't know."""
    rows = _select(bundle)
    wb = Workbook()
    wb.remove(wb.active)
    if guide:
        ws = wb.create_sheet("Guide")
        ws.append(["Sheet", "Column", "Required", "What to enter"])
        for c in ws[1]:
            c.font = Font(bold=True)
        for s in spec_json():
            for col in s["columns"]:
                ws.append([s["title"], col["header"], "Yes" if col["required"] else "", col["note"]])
        ws.append([])
        ws.append(["Fill the sheets you need and delete or leave empty the others. Keep row 1 as it is; "
                   "highlighted headers must be filled on every row."])
        for letter, w in zip("ABCD", (24, 20, 10, 90)):
            ws.column_dimensions[letter].width = w
    counts = {}
    for spec in SHEETS:
        ws = wb.create_sheet(spec.title)
        ws.append([h for h, _ in spec.columns])
        for c in ws[1]:
            c.font = Font(bold=True)
            if c.value in spec.required:
                c.fill = REQUIRED_FILL
            if note(spec.title, c.value):
                c.comment = Comment(note(spec.title, c.value), "Terras ERP")
        ws.freeze_panes = "A2"
        for r in rows[spec.key]:
            ws.append([_cell(f, r.get(f)) for _, f in spec.columns])
        for i, (h, _) in enumerate(spec.columns, start=1):
            wide = h in ("Name", "Category", "Address", "Legacy codes")
            ws.column_dimensions[ws.cell(1, i).column_letter].width = 40 if wide else max(12, len(h) + 4)
        counts[spec.title] = len(rows[spec.key])
    wb.save(path)
    return counts


def _text(v):
    if v is None:
        return None
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    v = str(v).strip()
    return v or None


def _problem(sheet, row, key, reason):
    return {"sheet": sheet, "row": row, "key": key, "reason": reason}


PREVIEW_ROWS = 500


def preview_workbook(data: bytes) -> list[dict]:
    """The known sheets as uploaded, for the screen's spreadsheet view: header row,
    then up to PREVIEW_ROWS non-empty rows keyed by their Excel row number."""
    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception:
        return []
    titles = {t.strip().lower(): t for t in wb.sheetnames}
    out = []
    for spec in SHEETS:
        if spec.title.lower() not in titles:
            continue
        it = wb[titles[spec.title.lower()]].iter_rows(values_only=True)
        header = [_text(v) for v in next(it, ())]
        rows, total = [], 0
        for n, values in enumerate(it, start=2):
            cells = [_text(v) for v in values]
            if not any(cells):
                continue
            total += 1
            if len(rows) < PREVIEW_ROWS:
                rows.append({"n": n, "cells": cells})
        while header and header[-1] is None:
            header.pop()
        out.append({"title": spec.title, "header": header, "rows": rows, "total": total})
    return out


def read_workbook(data: bytes) -> tuple[dict[str, list[dict]], list[dict]]:
    """Uploaded workbook -> ({sheet key: [row dicts with _row]}, problems). Unknown
    sheets are ignored; a row with a problem is left out and reported instead."""
    rows: dict[str, list[dict]] = {s.key: [] for s in SHEETS}
    try:
        wb = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception:
        return rows, [_problem(None, None, None, "not an Excel workbook (.xlsx)")]
    problems: list[dict] = []
    titles = {t.strip().lower(): t for t in wb.sheetnames}
    for spec in SHEETS:
        if spec.title.lower() not in titles:
            continue
        it = wb[titles[spec.title.lower()]].iter_rows(values_only=True)
        header = [(_text(h) or "").lower() for h in next(it, ())]
        col = {h: header.index(h.lower()) for h, _ in spec.columns if h.lower() in header}
        missing = [h for h in spec.required if h not in col]
        if missing:
            problems.append(_problem(spec.title, None, None, "missing column: " + ", ".join(missing)))
            continue
        seen: set = set()
        for n, values in enumerate(it, start=2):
            if not any(v not in (None, "") for v in values):
                continue
            raw = {f: (values[col[h]] if h in col and col[h] < len(values) else None) for h, f in spec.columns}
            r = {f: _text(v) for f, v in raw.items()}
            if spec.key == "opening_stock" and not r["ref"]:
                r["ref"] = f'{r["location_code"] or ""}|{r["batch_number"] or ""}|{r["item_code"] or ""}'
            key = r.get(spec.key_field)
            bad = next((f"{h} is required" for h in spec.required if not r[dict(spec.columns)[h]]), None)
            if not bad and "qty" in r:
                try:
                    r["qty"] = float(raw["qty"])
                except (TypeError, ValueError):
                    bad = "Qty must be a number"
                try:
                    r["size_measurement"] = float(raw["size_measurement"]) if r["size_measurement"] else None
                except (TypeError, ValueError):
                    bad = bad or "Size measurement must be a number"
            if not bad and r.get("weight_per_unit"):
                try:
                    r["weight_per_unit"] = float(raw["weight_per_unit"])
                except (TypeError, ValueError):
                    bad = "Weight/unit must be a number"
            if not bad and spec.key == "opening_stock":
                if key in seen:
                    bad = f"Legacy ref {key} is used twice in this sheet"
                seen.add(key)
            if bad:
                problems.append(_problem(spec.title, n, key, bad))
                continue
            if "lot_tracked" in r:
                r["lot_tracked"] = (r["lot_tracked"] or "").lower() in ("yes", "y", "true", "1")
            if "legacy_codes" in r:
                r["legacy_codes"] = [c.strip() for c in (r["legacy_codes"] or "").split(",") if c.strip()]
            r["_row"] = n
            rows[spec.key].append(r)
    return rows, problems


if __name__ == "__main__":
    bundle_dir, out = sys.argv[1], sys.argv[2]
    bundle = {}
    for name in ("partners", "items", "opening_stock", "colors"):
        p = os.path.join(bundle_dir, f"{name}.json")
        if os.path.exists(p):
            with open(p, encoding="utf-8") as f:
                bundle[name] = json.load(f)
    for title, n in write_workbook(bundle, out).items():
        print(f"  {title}: {n} rows")
