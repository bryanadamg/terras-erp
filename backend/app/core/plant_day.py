from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

PLANT_ZONE = ZoneInfo("Asia/Jakarta")


def plant_today(now: datetime | None = None) -> date:
    """The mill's calendar day. Use this, not `date.today()`: the server runs on UTC,
    where it is still yesterday until 07:00 in Jakarta."""
    return (now or datetime.now(timezone.utc)).astimezone(PLANT_ZONE).date()
