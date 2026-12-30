"""Scoring: market data -> bars -> features -> model -> signal.

Fail-closed: if market data is unreachable, too short, or stale, the result is status
UNAVAILABLE with a reason. The service never returns a made-up HOLD.
Scoring itself never places orders. The Phase 7 strategy runner (strategy.py) reads these
signals and decides; it is off unless STRATEGY_ENABLED=true.
"""

from __future__ import annotations

import json
import logging
import threading
import time
from collections import deque
from collections.abc import Callable
from datetime import UTC, datetime

import numpy as np

from . import telemetry
from .bars import to_minute_bars
from .cache import SignalCache
from .clients.market_data import MarketDataClient, MarketDataUnavailable
from .config import Settings
from .features import FEATURE_NAMES, feature_matrix
from .models import baseline
from .models.ml import SignalModel
from .store import HistoryStore

log = logging.getLogger("strategy-signal-service")


def _iso(ts: datetime) -> str:
    return ts.astimezone(UTC).isoformat().replace("+00:00", "Z")


class _SymbolState:
    def __init__(self, model: SignalModel, ring_size: int) -> None:
        self.model = model
        self.trained_at_monotonic: float | None = None
        self.latest: dict[str, object] | None = None
        self.history: deque[dict[str, object]] = deque(maxlen=ring_size)


class SignalService:
    def __init__(
        self,
        settings: Settings,
        market_data: MarketDataClient,
        cache: SignalCache,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        monotonic: Callable[[], float] = time.monotonic,
        store: HistoryStore | None = None,
    ) -> None:
        self.settings = settings
        self.store = store
        self.market_data = market_data
        self.cache = cache
        self._clock = clock
        self._monotonic = monotonic
        self._lock = threading.Lock()
        self._state = {
            s: _SymbolState(SignalModel(settings.horizon_bars, settings.min_holdout_rows), settings.history_ring_size)
            for s in settings.symbols
        }

    @property
    def symbols(self) -> tuple[str, ...]:
        return self.settings.symbols

    def latest(self, symbol: str) -> dict[str, object] | None:
        with self._lock:
            state = self._state[symbol]
            return None if state.latest is None else dict(state.latest)

    def history(self, symbol: str, limit: int) -> list[dict[str, object]]:
        if self.store is not None:
            return self.store.signals(symbol, limit)  # durable, newest first
        with self._lock:
            items = list(self._state[symbol].history)
        return items[-limit:][::-1]  # newest first, like market-data history

    def model_info(self) -> dict[str, object]:
        with self._lock:
            return {
                s: (st.model.report.to_dict() if st.model.report else None) for s, st in self._state.items()
            }

    def score_all(self) -> list[dict[str, object]]:
        return [self.score(s) for s in self.symbols]

    def score(self, symbol: str) -> dict[str, object]:
        if symbol not in self._state:
            raise KeyError(symbol)
        started = time.perf_counter()
        result = self._compute(symbol)
        result["duration_ms"] = round((time.perf_counter() - started) * 1000, 2)
        with self._lock:
            state = self._state[symbol]
            state.latest = result
            state.history.append(result)
        self.cache.put(symbol, result)
        telemetry.record_signal(result)
        if self.store is not None:
            try:
                self.store.add_signal(result)
            except Exception:  # history must never break scoring
                log.exception("could not save signal history for %s", symbol)
        log.info(
            json.dumps(
                {
                    "event": "signal_scored",
                    "symbol": symbol,
                    "status": result["status"],
                    "reason": result["reason"],
                    "signal": result["signal"],
                    "model_used": result["model_used"],
                    "prob_up": result["prob_up"],
                    "duration_ms": result["duration_ms"],
                }
            )
        )
        return dict(result)

    def _unavailable(self, symbol: str, reason: str, bars: int = 0) -> dict[str, object]:
        state = self._state[symbol]
        return {
            "symbol": symbol,
            "status": "UNAVAILABLE",
            "reason": reason,
            "signal": None,
            "prob_up": None,
            "confidence": None,
            "anomaly": None,
            "model_used": None,
            "features": None,
            "bars": bars,
            "last_price": None,
            "last_bar_time": None,
            "generated_at": _iso(self._clock()),
            "model": state.model.report.to_dict() if state.model.report else None,
        }

    def _compute(self, symbol: str) -> dict[str, object]:
        s = self.settings
        try:
            ticks = self.market_data.history(symbol, s.history_minutes)
        except MarketDataUnavailable as exc:
            return self._unavailable(symbol, f"market data unavailable: {exc}")

        if not ticks:
            return self._unavailable(symbol, "no market data in the window")
        newest = max(t.time for t in ticks)
        age = (self._clock() - newest).total_seconds()
        if age > s.stale_seconds:
            return self._unavailable(symbol, f"market data is stale ({int(age)} s old, limit {s.stale_seconds} s)")

        bars = to_minute_bars(ticks, s.max_ffill_bars)
        if len(bars) < s.min_bars:
            return self._unavailable(symbol, f"not enough history: {len(bars)} bars, need {s.min_bars}", len(bars))

        prices = np.array([b.price for b in bars], dtype=float)
        state = self._state[symbol]
        now_mono = self._monotonic()
        if state.trained_at_monotonic is None or now_mono - state.trained_at_monotonic >= s.retrain_interval_seconds:
            state.model.fit(prices, self._clock())
            state.trained_at_monotonic = now_mono

        row = feature_matrix(prices)[-1]
        if np.isnan(row).any():
            return self._unavailable(symbol, "features not ready", len(bars))

        if state.model.ready:
            p = state.model.prob_up(row)
            model_used = "ml"
        else:
            p = baseline.prob_up(row)
            model_used = "baseline"

        signal = "BUY" if p >= s.buy_threshold else "SELL" if p <= s.sell_threshold else "HOLD"
        z = float(row[FEATURE_NAMES.index("z_last")])
        return {
            "symbol": symbol,
            "status": "OK",
            "reason": None,
            "signal": signal,
            "prob_up": round(p, 4),
            "confidence": round(abs(p - 0.5) * 2, 4),
            "anomaly": abs(z) > s.anomaly_z,
            "model_used": model_used,
            "features": {name: round(float(v), 6) for name, v in zip(FEATURE_NAMES, row, strict=True)},
            "bars": len(bars),
            "last_price": float(prices[-1]),
            "last_bar_time": _iso(bars[-1].minute),
            "generated_at": _iso(self._clock()),
            "model": state.model.report.to_dict() if state.model.report else None,
        }
