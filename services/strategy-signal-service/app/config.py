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


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value in (None, ""):
        return default
    lowered = value.strip().lower()
    if lowered in ("1", "true", "yes", "on"):
        return True
    if lowered in ("0", "false", "no", "off"):
        return False
    raise ValueError(f"{name} must be true or false, got {value!r}")


def _symbols(name: str, default: str) -> tuple[str, ...]:
    raw = _env_str(name, default)
    symbols = tuple(s.strip().upper() for s in raw.split(",") if s.strip())
    if not symbols:
        raise ValueError(f"{name} must name at least one symbol")
    return symbols


def _env_symbols() -> tuple[str, ...]:
    return _symbols("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")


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

    # Durable signal and decision history (Phase 7). SQLite file, created on first start.
    db_path: str = field(default_factory=lambda: _env_str("SIGNAL_DB_PATH", "data/ledgerbull-signals.db"))
    retention_days: int = field(default_factory=lambda: _env_int("SIGNAL_RETENTION_DAYS", 30))

    # Strategy runner (Phase 7). OFF by default: nothing trades until STRATEGY_ENABLED=true.
    strategy_enabled: bool = field(default_factory=lambda: _env_bool("STRATEGY_ENABLED", False))
    strategy_symbols: tuple[str, ...] = field(default_factory=lambda: _symbols("STRATEGY_SYMBOLS", "BTC-USD"))
    strategy_allow_short: bool = field(default_factory=lambda: _env_bool("STRATEGY_ALLOW_SHORT", False))
    strategy_order_quantity: int = field(default_factory=lambda: _env_int("STRATEGY_ORDER_QUANTITY", 1))
    strategy_max_position: int = field(default_factory=lambda: _env_int("STRATEGY_MAX_POSITION", 5))
    strategy_min_confidence: float = field(default_factory=lambda: _env_float("STRATEGY_MIN_CONFIDENCE", 0.3))
    strategy_cooldown_seconds: int = field(default_factory=lambda: _env_int("STRATEGY_COOLDOWN_SECONDS", 300))
    strategy_max_orders_per_hour: int = field(default_factory=lambda: _env_int("STRATEGY_MAX_ORDERS_PER_HOUR", 6))
    # false = the runner only acts on POST /api/strategy/run-once, never on its own timer.
    strategy_auto_run: bool = field(default_factory=lambda: _env_bool("STRATEGY_AUTO_RUN", True))
    # Lets run-once take a forced signal. For the live pipeline check only; never on in normal runs.
    strategy_test_hooks: bool = field(default_factory=lambda: _env_bool("STRATEGY_TEST_HOOKS", False))
    execution_url: str = field(default_factory=lambda: _env_str("EXECUTION_URL", "http://localhost:8082"))
    position_url: str = field(default_factory=lambda: _env_str("POSITION_URL", "http://localhost:8083"))
    # Phase 8: shared token. Sent on calls to execution/position, and required on our own /api/**
    # (the gateway adds it). Empty = check off (unit tests, old local setups).
    internal_token: str = field(default_factory=lambda: _env_str("INTERNAL_SERVICE_TOKEN", ""))
    # Phase 9: circuit breakers on outbound calls (market-data, position, execution).
    circuit_failure_threshold: int = field(default_factory=lambda: _env_int("CIRCUIT_FAILURE_THRESHOLD", 5))
    circuit_open_seconds: float = field(default_factory=lambda: _env_float("CIRCUIT_OPEN_SECONDS", 10.0))
    trading_timeout_seconds: float = field(default_factory=lambda: _env_float("TRADING_TIMEOUT_SECONDS", 3.0))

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
        unknown = [s for s in self.strategy_symbols if s not in self.symbols]
        if unknown:
            raise ValueError(f"STRATEGY_SYMBOLS must be a subset of SIGNAL_SYMBOLS, unknown: {unknown}")
        if self.strategy_order_quantity < 1:
            raise ValueError("STRATEGY_ORDER_QUANTITY must be at least 1")
        if self.strategy_max_position < self.strategy_order_quantity:
            raise ValueError("STRATEGY_MAX_POSITION must be at least STRATEGY_ORDER_QUANTITY")
        if not 0.0 <= self.strategy_min_confidence <= 1.0:
            raise ValueError("STRATEGY_MIN_CONFIDENCE must be in [0.0, 1.0]")
        if self.strategy_cooldown_seconds < 0 or self.strategy_max_orders_per_hour < 1:
            raise ValueError("STRATEGY_COOLDOWN_SECONDS must be >= 0 and STRATEGY_MAX_ORDERS_PER_HOUR >= 1")
        if self.retention_days < 1:
            raise ValueError("SIGNAL_RETENTION_DAYS must be at least 1")
