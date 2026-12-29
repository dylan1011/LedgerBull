"""Turn irregular ticks into 1-minute bars (last price in each minute).

Small gaps (up to max_ffill missing minutes) are forward-filled. A bigger gap breaks the
series: only the newest unbroken run is kept, so features never span a data outage.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from .clients.market_data import Tick

ONE_MINUTE = timedelta(minutes=1)


@dataclass(frozen=True)
class Bar:
    minute: datetime  # UTC, floored to the minute
    price: float
    filled: bool = False  # True when the price was carried forward from the previous bar


def _floor_minute(ts: datetime) -> datetime:
    utc = ts.astimezone(UTC)
    return utc.replace(second=0, microsecond=0)


def to_minute_bars(ticks: Iterable[Tick], max_ffill: int = 2) -> list[Bar]:
    last_in_minute: dict[datetime, tuple[datetime, float]] = {}
    for tick in ticks:
        minute = _floor_minute(tick.time)
        seen = last_in_minute.get(minute)
        if seen is None or tick.time >= seen[0]:
            last_in_minute[minute] = (tick.time, tick.price)

    if not last_in_minute:
        return []

    minutes = sorted(last_in_minute)
    bars: list[Bar] = [Bar(minutes[0], last_in_minute[minutes[0]][1])]
    for minute in minutes[1:]:
        gap = int((minute - bars[-1].minute) / ONE_MINUTE) - 1
        if gap > max_ffill:
            bars = []  # outage: restart the series from here
        else:
            for _ in range(gap):
                bars.append(Bar(bars[-1].minute + ONE_MINUTE, bars[-1].price, filled=True))
        bars.append(Bar(minute, last_in_minute[minute][1]))
    return bars
