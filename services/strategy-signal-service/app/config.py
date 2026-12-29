"""Settings for the strategy-signal service.

Every value can be overridden with an environment variable. Defaults are safe for local
development and match the other LedgerBull services (market-data on 8081, Redis on 6379).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field


def _env_str(name: str, default: str) -> str:
    value = os.getenv(name)
    return value if value not in (None, "") else default


def _env_int(name: str, default: int) -> int:
    value = os.getenv(name)
    if value in (None, ""):
        return default
    try:
        return int(value)
    except ValueError as exc:
        raise ValueError(f"{name} must be an integer, got {value!r}") from exc


def _env_float(name: str, default: float) -> float:
    value = os.getenv(name)
    if value in (None, ""):
        return default
    try:
        return float(value)
    except ValueError as exc:
        raise ValueError(f"{name} must be a number, got {value!r}") from exc


def _env_symbols() -> tuple[str, ...]:
    raw = _env_str("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")
    symbols = tuple(s.strip().upper() for s in raw.split(",") if s.strip())
    if not symbols:
        raise ValueError("SIGNAL_SYMBOLS must name at least one symbol")
    return symbols


@dataclass(frozen=True)
class Settings:
    market_data_url: str = field(default_factory=lambda: _env_str("MARKET_DATA_URL", "http://localhost:8081"))
    redis_host: str = field(default_factory=lambda: _env_str("REDIS_HOST", "localhost"))
    redis_port: int = field(default_factory=lambda: _env_int("REDIS_PORT", 6379))
    symbols: tuple[str, ...] = field(default_factory=_env_symbols)

    # Data window and fail-closed guards.
    history_minutes: int = field(default_factory=lambda: _env_int("SIGNAL_HISTORY_MINUTES", 1440))
    min_bars: int = field(default_factory=lambda: _env_int("SIGNAL_MIN_BARS", 60))
    stale_seconds: int = field(default_factory=lambda: _env_int("SIGNAL_STALE_SECONDS", 120))
    max_ffill_bars: int = field(default_factory=lambda: _env_int("SIGNAL_MAX_FFILL_BARS", 2))

    # Model.
    horizon_bars: int = field(default_factory=lambda: _env_int("SIGNAL_HORIZON_BARS", 5))
    buy_threshold: float = field(default_factory=lambda: _env_float("SIGNAL_BUY_THRESHOLD", 0.60))
    sell_threshold: float = field(default_factory=lambda: _env_float("SIGNAL_SELL_THRESHOLD", 0.40))
    anomaly_z: float = field(default_factory=lambda: _env_float("SIGNAL_ANOMALY_Z", 3.0))
    min_holdout_rows: int = field(default_factory=lambda: _env_int("SIGNAL_MIN_HOLDOUT_ROWS", 20))

    # Scheduling.
    score_interval_seconds: int = field(default_factory=lambda: _env_int("SIGNAL_SCORE_INTERVAL_SECONDS", 60))
    retrain_interval_seconds: int = field(default_factory=lambda: _env_int("SIGNAL_RETRAIN_INTERVAL_SECONDS", 900))

    # Clients.
    http_timeout_seconds: float = field(default_factory=lambda: _env_float("MARKET_DATA_TIMEOUT_SECONDS", 2.0))
    http_retries: int = field(default_factory=lambda: _env_int("MARKET_DATA_RETRIES", 2))
    redis_ttl_seconds: int = field(default_factory=lambda: _env_int("SIGNAL_REDIS_TTL_SECONDS", 120))
    history_ring_size: int = field(default_factory=lambda: _env_int("SIGNAL_HISTORY_RING_SIZE", 500))

    def __post_init__(self) -> None:
        if not 0.5 < self.buy_threshold <= 1.0:
            raise ValueError("SIGNAL_BUY_THRESHOLD must be in (0.5, 1.0]")
        if not 0.0 <= self.sell_threshold < 0.5:
            raise ValueError("SIGNAL_SELL_THRESHOLD must be in [0.0, 0.5)")
        if self.horizon_bars < 1:
            raise ValueError("SIGNAL_HORIZON_BARS must be at least 1")
        if self.min_bars < 40:
            raise ValueError("SIGNAL_MIN_BARS must be at least 40 (features need a 30-bar warm-up)")
        if not 1 <= self.history_minutes <= 1440:
            raise ValueError("SIGNAL_HISTORY_MINUTES must be 1..1440 (market-data history limit)")
