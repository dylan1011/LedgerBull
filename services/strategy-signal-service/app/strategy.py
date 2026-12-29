"""Strategy runner (Phase 7): signal -> decision -> order through execution -> risk.

Safe by design:
  * OFF unless STRATEGY_ENABLED=true. When off, run-once is a dry run that places nothing.
  * Long-only by default: a SELL only sells what is held. STRATEGY_ALLOW_SHORT=true allows
    going short down to -STRATEGY_MAX_POSITION.
  * Own guards before any order: signal must be OK, not an anomaly, not HOLD, confident
    enough; position must be readable (fail closed) and not killed; cooldown and an hourly
    order cap stop the runner from churning.
  * The order still goes through execution-service, so the pre-trade risk checks and the
    kill switch decide last. The runner never talks to the matching engine.
  * Every decision is saved with its reason, including HOLD and SKIP.
"""

from __future__ import annotations

import itertools
import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from .clients.trading import OrderSender, PositionReader, PositionView
from .config import Settings
from .store import HistoryStore

log = logging.getLogger("strategy-signal-service.strategy")

HOLD = "HOLD"
SKIP = "SKIP"
ORDER = "ORDER"
DRY_RUN = "DRY_RUN"


def _iso(ts: datetime) -> str:
    return ts.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _parse(raw: str) -> datetime:
    return datetime.fromisoformat(raw.replace("Z", "+00:00"))


@dataclass(frozen=True)
class Plan:
    decision: str  # HOLD | SKIP | ORDER
    reason: str
    side: str | None = None
    quantity: int | None = None


def plan(
    signal: dict[str, object] | None,
    position: PositionView | None,
    settings: Settings,
    now: datetime,
    last_order_at: datetime | None,
    orders_last_hour: int,
) -> Plan:
    """Pure decision rules. No I/O, so every rule is unit tested."""
    s = settings
    if not signal or signal.get("status") != "OK":
        why = (signal or {}).get("reason") or "no signal yet"
        return Plan(HOLD, f"signal unavailable: {why}")
    if signal.get("anomaly"):
        return Plan(HOLD, "price anomaly in the last bar, no trade")
    action = signal.get("signal")
    if action not in ("BUY", "SELL"):
        return Plan(HOLD, "signal is HOLD")
    confidence = float(signal.get("confidence") or 0.0)
    if confidence < s.strategy_min_confidence:
        return Plan(HOLD, f"confidence {confidence:.4f} below minimum {s.strategy_min_confidence:.4f}")

    if position is None:
        return Plan(SKIP, "position data unavailable (fail-closed)")
    if position.killed:
        return Plan(SKIP, "symbol halted by the loss-limit kill switch")
    if orders_last_hour >= s.strategy_max_orders_per_hour:
        return Plan(SKIP, f"hourly order cap reached ({s.strategy_max_orders_per_hour})")
    if last_order_at is not None:
        wait = s.strategy_cooldown_seconds - (now - last_order_at).total_seconds()
        if wait > 0:
            return Plan(SKIP, f"cooldown, {int(wait) + 1} s left")

    net = position.net_quantity
    size = s.strategy_order_quantity
    if action == "BUY":
        room = s.strategy_max_position - net
        if room <= 0:
            return Plan(SKIP, f"at max long position ({net} of {s.strategy_max_position})")
        return Plan(ORDER, "signal BUY", "BUY", min(size, room))

    floor = -s.strategy_max_position if s.strategy_allow_short else 0
    room = net - floor
    if room <= 0:
        if not s.strategy_allow_short:
            return Plan(SKIP, "long-only: nothing to sell")
        return Plan(SKIP, f"at max short position ({net} of -{s.strategy_max_position})")
    return Plan(ORDER, "signal SELL", "SELL", min(size, room))


def override_signal(symbol: str, action: str, now: datetime) -> dict[str, object]:
    """A forced OK signal for the live pipeline check (STRATEGY_TEST_HOOKS only)."""
    return {
        "symbol": symbol,
        "status": "OK",
        "reason": None,
        "signal": action,
        "prob_up": 1.0 if action == "BUY" else 0.0 if action == "SELL" else 0.5,
        "confidence": 1.0 if action in ("BUY", "SELL") else 0.0,
        "anomaly": False,
        "model_used": "override",
        "generated_at": _iso(now),
    }


class StrategyRunner:
    def __init__(
        self,
        settings: Settings,
        store: HistoryStore,
        positions: PositionReader,
        orders: OrderSender,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.settings = settings
        self.store = store
        self.positions = positions
        self.orders = orders
        self._clock = clock
        self._lock = threading.Lock()
        self._seq = itertools.count()
        self.last_run_at: str | None = None

    def now(self) -> datetime:
        return self._clock()

    @property
    def enabled(self) -> bool:
        return self.settings.strategy_enabled

    def new_order_id(self) -> str:
        # Numeric (execution and the engine need a number), unique across restarts: ms clock x 1000.
        millis = int(self._clock().timestamp() * 1000)
        return str(millis * 1000 + next(self._seq) % 1000)

    def run_cycle(
        self,
        signals: dict[str, dict[str, object] | None],
        dry_run: bool,
    ) -> list[dict[str, object]]:
        """One pass over the strategy symbols. Serialized so two passes never overlap."""
        with self._lock:
            out = [self._run_symbol(sym, signals.get(sym), dry_run) for sym in self.settings.strategy_symbols]
            self.last_run_at = _iso(self._clock())
            return out

    def _run_symbol(self, symbol: str, signal: dict[str, object] | None, dry_run: bool) -> dict[str, object]:
        now = self._clock()
        needs_position = bool(signal and signal.get("status") == "OK" and signal.get("signal") in ("BUY", "SELL"))
        position = self.positions.get(symbol) if needs_position else None
        last_raw = self.store.last_order_time(symbol)
        last_at = _parse(last_raw) if last_raw else None
        recent = len(self.store.order_times_since(symbol, now - timedelta(hours=1)))
        p = plan(signal, position, self.settings, now, last_at, recent)

        record: dict[str, object] = {
            "created_at": _iso(now),
            "symbol": symbol,
            "decision": p.decision,
            "side": p.side,
            "quantity": p.quantity,
            "reason": p.reason,
            "signal": (signal or {}).get("signal"),
            "prob_up": (signal or {}).get("prob_up"),
            "confidence": (signal or {}).get("confidence"),
            "model_used": (signal or {}).get("model_used"),
            "net_before": position.net_quantity if position else None,
        }
        if p.decision == ORDER:
            if dry_run:
                record["decision"] = DRY_RUN
                record["reason"] = f"{p.reason} (dry run, no order sent)"
            else:
                order_id = self.new_order_id()
                result = self.orders.market_order(order_id, symbol, p.side or "", p.quantity or 0)
                record.update(
                    order_id=order_id,
                    order_result=result.result,
                    order_detail=result.detail,
                    filled_qty=result.filled_quantity,
                )
        saved = self.store.add_decision(record)
        log.info(
            "strategy_decision symbol=%s decision=%s side=%s qty=%s result=%s reason=%s",
            symbol,
            saved["decision"],
            saved["side"],
            saved["quantity"],
            saved.get("order_result"),
            saved["reason"],
        )
        return saved

    def status(self) -> dict[str, object]:
        s = self.settings
        now = self._clock()
        return {
            "enabled": s.strategy_enabled,
            "auto_run": s.strategy_auto_run,
            "mode": "LONG_SHORT" if s.strategy_allow_short else "LONG_ONLY",
            "symbols": list(s.strategy_symbols),
            "order_type": "MARKET",
            "order_quantity": s.strategy_order_quantity,
            "max_position": s.strategy_max_position,
            "min_confidence": s.strategy_min_confidence,
            "cooldown_seconds": s.strategy_cooldown_seconds,
            "max_orders_per_hour": s.strategy_max_orders_per_hour,
            "run_interval_seconds": s.score_interval_seconds,
            "test_hooks": s.strategy_test_hooks,
            "last_run_at": self.last_run_at,
            "orders_last_hour": {
                sym: len(self.store.order_times_since(sym, now - timedelta(hours=1))) for sym in s.strategy_symbols
            },
        }
