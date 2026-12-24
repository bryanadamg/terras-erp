"""Settings → Data Import: check or import the legacy migration workbook.

The legacy loader is the engine (insert-only, re-runnable). Sheets always run in a
fixed order so stock never arrives before its items. Check runs every chosen sheet
in one transaction and rolls it back, so a stock row can see an item the Items
sheet would create; Import commits sheet by sheet.
"""
from sqlalchemy.ext.asyncio import AsyncSession

from app.legacy.load import load_masters, load_opening_stock
from app.legacy.workbook import SHEETS, read_workbook

# Colours before stock: an opening-stock row may name a colour the sheet creates.
ORDER = ["Suppliers", "Colours", "Combos", "Items - raw", "Items - finished goods", "Opening stock"]
SPEC = {s.title: s for s in SHEETS}
# The item form's Weight unit choices (InventoryView), keyed case-insensitively.
WEIGHT_UNITS = {u.lower(): u for u in ("g/y", "gsm", "g/m²", "oz/yd²")}


class WorkbookUnreadable(ValueError):
    pass


class _Ticking(list):
    """A sheet's rows that report each row the loader walks, so the screen can show
    how far a check/import has got without the loader knowing about progress."""
    def __init__(self, rows, tick):
        super().__init__(rows)
        self.tick = tick

    def __iter__(self):
        for r in super().__iter__():
            self.tick()
            yield r


def _validate(title: str, rows: list[dict]) -> tuple[list[dict], list[dict]]:
    """Checks the loader can't express as a reject: bad enumerations, empty quantities."""
    keep, problems = [], []
    for r in rows:
        bad = None
        if title == "Suppliers":
            r["type"] = (r.get("type") or "SUPPLIER").upper()
            if r["type"] not in ("SUPPLIER", "CUSTOMER"):
                bad = "Type must be SUPPLIER or CUSTOMER"
        elif title.startswith("Items"):
            r["variant_type"] = (r.get("variant_type") or "").lower() or None
            if r["variant_type"] not in (None, "color", "combo"):
                bad = "Variant type must be empty, color or combo"
            elif r.get("weight_per_unit") is not None and not r["weight_per_unit"] > 0:
                bad = "Weight/unit must be more than 0"
            elif r.get("weight_unit") and r["weight_unit"].lower() not in WEIGHT_UNITS:
                bad = "Weight unit must be one of " + ", ".join(WEIGHT_UNITS.values())
            elif r.get("weight_unit"):
                r["weight_unit"] = WEIGHT_UNITS[r["weight_unit"].lower()]
            elif r.get("weight_per_unit"):
                r["weight_unit"] = "g/y"   # the item form's default
        elif title in ("Colours", "Combos") and len(r["code"]) > 64:
            bad = "Code must be 64 characters or fewer"
        elif title in ("Colours", "Combos") and len(r["name"]) > 255:
            bad = "Name must be 255 characters or fewer"
        elif title == "Opening stock" and not r["qty"] > 0:
            bad = "Qty must be more than 0"
        if bad:
            problems.append({"row": r["_row"], "key": r.get(SPEC[title].key_field), "reason": bad})
        else:
            keep.append(r)
    return keep, problems


async def _run_sheet(db: AsyncSession, title: str, rows: list[dict], *, commit: bool, user_id,
                     tick=None) -> tuple[dict, list]:
    rejects: list[dict] = []
    walk = (lambda xs: _Ticking(xs, tick)) if tick else (lambda xs: xs)
    common = {"dry_run": not commit, "rollback": False, "rejects": rejects, "user_id": user_id}
    if title == "Suppliers":
        bundle = {"partners": walk([dict(r, status="NEW") for r in rows])}
        counts = (await load_masters(db, bundle, only=["partners"], **common))["partners"]
    elif title == "Colours":
        bundle = {"colors": walk([dict(r, status="NEW") for r in rows])}
        counts = (await load_masters(db, bundle, only=["colors"], **common))["colors"]
    elif title == "Combos":
        counts = (await load_masters(db, {"combos": walk(rows)}, only=["combos"], **common))["combos"]
    elif title.startswith("Items"):
        bundle = {"items": walk([dict(r, status="NEW", material=None, sizes=[]) for r in rows])}
        counts = (await load_masters(db, bundle, only=["items"], **common))["items"]
    else:
        bundle = {"opening_stock": walk([dict(r, legacy_item=r.get("legacy_item") or r["item_code"]) for r in rows])}
        counts = (await load_opening_stock(db, bundle, **common))["stock"]
        counts.pop("outside_filter", None)
    row_of = {r.get(SPEC[title].key_field): r["_row"] for r in rows}
    return dict(counts), [{"row": row_of.get(x["key"]), "key": x["key"], "reason": x["reason"]} for x in rejects]


async def run_import(db: AsyncSession, data: bytes, sheets: list[str] | None, *, commit: bool, user_id,
                     progress=None) -> dict:
    """`progress(done, total, sheet)` is called as rows are walked, if given."""
    rows_by_key, read_problems = read_workbook(data)
    fatal = [p for p in read_problems if p["sheet"] is None]
    if fatal:
        raise WorkbookUnreadable(fatal[0]["reason"])

    present = [t for t in ORDER
               if rows_by_key[SPEC[t].key] or any(p["sheet"] == t for p in read_problems)]
    chosen = set(sheets) if sheets else set(present)
    total = sum(len(rows_by_key[SPEC[t].key]) for t in present if t in chosen)
    done = 0
    report = []
    try:
        for title in present:
            rows = rows_by_key[SPEC[title].key]
            problems = [{"row": p["row"], "key": p["key"], "reason": p["reason"]}
                        for p in read_problems if p["sheet"] == title]
            entry = {"title": title, "rows": len(rows) + len([p for p in problems if p["row"]]),
                     "selected": title in chosen, "counts": {}, "problems": problems}
            if entry["selected"]:
                rows, invalid = _validate(title, rows)
                done += len(invalid)
                tick = None
                if progress:
                    def tick(title=title):
                        nonlocal done
                        done += 1
                        progress(done, total, title)
                    progress(done, total, title)
                counts, rejects = await _run_sheet(db, title, rows, commit=commit, user_id=user_id, tick=tick)
                entry["counts"], entry["problems"] = counts, problems + invalid + rejects
            report.append(entry)
    finally:
        if not commit:
            await db.rollback()
    return {"sheets": report}
