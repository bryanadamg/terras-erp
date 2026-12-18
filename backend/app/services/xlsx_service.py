""".xlsx download — bold header (frozen), rows, optional bold footer, optional extra sheets.

Shared by every "Export Excel" button so the files look the same everywhere.
"""
import io
import re
from datetime import datetime
from typing import Iterable, Optional

from fastapi import Response

XLSX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def xlsx_response(
    sheet: str,
    header: list,
    rows: Iterable[list],
    filename: str,
    footer: Optional[list] = None,
    extra_sheets: Optional[list[tuple[str, list, Iterable[list]]]] = None,
) -> Response:
    """`filename` is a stem — sanitized and stamped with the export time here, so a
    caller-supplied name can't break out of the Content-Disposition header.
    `extra_sheets` adds (name, header, rows) sheets after the first."""
    from openpyxl import Workbook

    wb = Workbook()
    _fill_sheet(wb.active, sheet, header, rows, footer)
    for name, hdr, body in extra_sheets or []:
        _fill_sheet(wb.create_sheet(), name, hdr, body, None)

    buf = io.BytesIO()
    wb.save(buf)
    stem = re.sub(r"[^\w.-]+", "_", filename).strip("_") or "export"
    return Response(
        content=buf.getvalue(),
        media_type=XLSX_MEDIA_TYPE,
        headers={"Content-Disposition": f'attachment; filename="{stem}_{datetime.now():%Y%m%d-%H%M}.xlsx"'},
    )


def _fill_sheet(ws, sheet: str, header: list, rows: Iterable[list], footer: Optional[list]) -> None:
    from openpyxl.styles import Font

    # Excel forbids []:*?/\ in sheet names and caps them at 31 chars.
    ws.title = re.sub(r"[\[\]:*?/\\]", "-", sheet)[:31] or "Sheet1"
    ws.append(header)
    for row in rows:
        ws.append(row)
        # openpyxl stores any string starting with "=" as a formula — keep data as text
        # so a typed note or lot number can never execute in the recipient's Excel.
        for cell in ws[ws.max_row]:
            if cell.data_type == "f":
                cell.data_type = "s"
    if footer:
        ws.append([])
        ws.append(footer)
        for cell in ws[ws.max_row]:
            cell.font = Font(bold=True)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    ws.freeze_panes = "A2"


def zone_or_400(tz: str):
    """The viewer's display timezone, or a 400 for a name the tz database lacks."""
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    from fastapi import HTTPException
    try:
        return ZoneInfo(tz)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(status_code=400, detail=f"Unknown timezone '{tz}'")


def utc_day_filter(column, date_from, date_to, zone):
    """Conditions keeping `column` (a naive-UTC timestamp) within the viewer's local
    days `date_from`..`date_to`, both inclusive and either optional — what a list's
    From/To date boxes mean in the viewer's timezone, not in UTC."""
    from datetime import datetime, time, timedelta, timezone

    def utc(d):
        return datetime.combine(d, time.min, zone).astimezone(timezone.utc).replace(tzinfo=None)

    conds = []
    if date_from:
        conds.append(column >= utc(date_from))
    if date_to:
        conds.append(column < utc(date_to + timedelta(days=1)))
    return conds


def local_cell(dt: Optional[datetime], zone) -> Optional[datetime]:
    """A timestamp as the viewer's wall-clock time. Excel cells carry no timezone,
    so a naive value is taken as UTC (the `datetime.utcnow` columns) and converted."""
    if dt is None:
        return None
    from datetime import timezone
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).astimezone(zone).replace(tzinfo=None)
