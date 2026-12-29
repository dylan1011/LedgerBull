from __future__ import annotations

from datetime import UTC, datetime, timedelta

import numpy as np
import pytest

from app.cache import SignalCache
from app.clients.market_data import MarketDataUnavailable, Tick
from app.config import Settings
from app.service import SignalService

NOW = datetime(2026, 12, 28, 12, 0, 30, tzinfo=UTC)


def ticks_from_prices(prices, end: datetime = NOW, step_seconds: int = 60) -> list[Tick]:
    n = len(prices)
    return [Tick(end - timedelta(seconds=step_seconds * (n - 1 - i)), float(p)) for i, p in enumerate(prices)]


def momentum_series(n: int, seed: int = 7, phi: float = 0.6) -> np.ndarray:
    """Returns follow AR(1) with positive phi: up moves tend to follow up moves (learnable)."""
    rng = np.random.default_rng(seed)
    r = np.zeros(n)
    for i in range(1, n):
        r[i] = phi * r[i - 1] + rng.normal(0, 0.001)
    return 100.0 * np.exp(np.cumsum(r))


def noise_series(n: int, seed: int = 11) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return 100.0 * np.exp(np.cumsum(rng.normal(0, 0.001, n)))


class FakeMarketData:
    def __init__(self, ticks: list[Tick] | None = None, fail: bool = False) -> None:
        self.ticks = ticks or []
        self.fail = fail
        self.calls = 0

    def history(self, symbol: str, minutes: int) -> list[Tick]:
        self.calls += 1
        if self.fail:
            raise MarketDataUnavailable("connection refused")
        return list(reversed(self.ticks))  # market-data returns newest first

    def reachable(self, symbol: str) -> bool:
        return not self.fail


class FakeRedis:
    def __init__(self, down: bool = False) -> None:
        self.down = down
        self.store: dict[str, tuple[int, str]] = {}

    def setex(self, name: str, time: int, value: str) -> bool:
        if self.down:
            raise ConnectionError("redis down")
        self.store[name] = (time, value)
        return True

    def ping(self) -> bool:
        if self.down:
            raise ConnectionError("redis down")
        return True


@pytest.fixture
def settings(monkeypatch) -> Settings:
    monkeypatch.setenv("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")
    return Settings()


def make_service(settings: Settings, market: FakeMarketData, redis: FakeRedis | None = None) -> SignalService:
    cache = SignalCache(redis if redis is not None else FakeRedis(), settings.redis_ttl_seconds)
    return SignalService(settings, market, cache, clock=lambda: NOW, monotonic=lambda: 1000.0)
