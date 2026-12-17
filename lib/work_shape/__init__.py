"""Work-shape compiler ported from the Agent work patterns study (14 Dec 2026).

reader, turns, clock and report keep the study's timing rules unchanged. The study read a
fixed 22-day window from 16 Nov 2026; set_window moves that window so the same code can
read any period. daily turns one reading into mergeable per-UTC-day aggregates.
"""
import datetime as dt

from . import clock, reader, report

STUDY_START = dt.date(2026, 11, 16)
STUDY_DAYS = 22


def set_window(start, days):
    """Read events from UTC midnight on `start` for `days` days (end exclusive)."""
    if days < 1:
        raise ValueError("A window needs at least one day")
    reader._INPUT_ZERO = dt.datetime(start.year, start.month, start.day, tzinfo=dt.timezone.utc)
    reader._INPUT_LIMIT = days * 86400
    clock.DAYS = report.DAYS = days


def window():
    return reader._INPUT_ZERO.date(), clock.DAYS
