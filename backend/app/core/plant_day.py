from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import func

PLANT_ZONE = ZoneInfo("Asia/Jakarta")


def plant_today(now: datetime | None = None) -> date:
    """The mill's calendar day. Use this, not `date.today()`: the server runs on UTC,
    where it is still yesterday until 07:00 in Jakarta."""
    return (now or datetime.now(timezone.utc)).astimezone(PLANT_ZONE).date()


def plant_day_filter(column, day_from: str | None, day_to: str | None) -> list:
    """Conditions keeping a naive-UTC `column` within the mill's days `day_from`..`day_to`
    (yyyy-mm-dd from a date input), both inclusive and either optional."""
    from app.services.xlsx_service import utc_day_filter
    return utc_day_filter(
        column,
        date.fromisoformat(day_from) if day_from else None,
        date.fromisoformat(day_to) if day_to else None,
        PLANT_ZONE,
    )


def plant_time(column):
    """SQL: a naive-UTC `column` as the mill's wall-clock time."""
    return func.timezone(PLANT_ZONE.key, func.timezone("UTC", column))
