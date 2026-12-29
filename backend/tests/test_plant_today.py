from datetime import date, datetime, timezone

from app.core.plant_day import plant_today


def test_early_shift_is_already_the_new_day():
    assert plant_today(datetime(2026, 12, 28, 16, 59, tzinfo=timezone.utc)) == date(2026, 12, 28)
    assert plant_today(datetime(2026, 12, 28, 17, 0, tzinfo=timezone.utc)) == date(2026, 12, 29)
