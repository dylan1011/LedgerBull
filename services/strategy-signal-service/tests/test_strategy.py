from __future__ import annotations

from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from app.clients.trading import OrderResult, OrderSender, PositionReader, PositionView
from app.config import Settings
from app.main import create_app
from app.store import HistoryStore
from app.strategy import DRY_RUN, HOLD, ORDER, SKIP, StrategyRunner, override_signal, plan

from .conftest import NOW, FakeMarketData, make_service, momentum_series, ticks_from_prices


def sig(action: str = "BUY", confidence: float = 0.8, status: str = "OK", anomaly: bool = False) -> dict:
    return {
        "symbol": "BTC-USD",
        "status": status,
        "reason": None if status == "OK" else "market data unavailable",
        "signal": action if status == "OK" else None,
        "prob_up": 0.9,
        "confidence": confidence,
        "anomaly": anomaly,
        "model_used": "ml",
    }


@pytest.fixture
def cfg(monkeypatch) -> Settings:
    monkeypatch.setenv("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")
    monkeypatch.setenv("STRATEGY_SYMBOLS", "BTC-USD")
    monkeypatch.setenv("STRATEGY_ORDER_QUANTITY", "2")
    monkeypatch.setenv("STRATEGY_MAX_POSITION", "5")
    return Settings()


def with_env(monkeypatch, **env) -> Settings:
    for k, v in env.items():
        monkeypatch.setenv(k, str(v))
    return Settings()


FLAT = PositionView(0, False)

# ---------- pure rules ----------


def test_defaults_are_safe(monkeypatch):
    s = Settings()
    assert s.strategy_auto_run is True
    assert s.strategy_enabled is False
    assert s.strategy_allow_short is False
    assert s.strategy_test_hooks is False


def test_unavailable_signal_holds(cfg):
    p = plan(sig(status="UNAVAILABLE"), FLAT, cfg, NOW, None, 0)
    assert p.decision == HOLD and "unavailable" in p.reason
    assert plan(None, FLAT, cfg, NOW, None, 0).decision == HOLD


def test_hold_anomaly_and_low_confidence_hold(cfg):
    assert plan(sig("HOLD"), FLAT, cfg, NOW, None, 0).decision == HOLD
    assert plan(sig(anomaly=True), FLAT, cfg, NOW, None, 0).decision == HOLD
    p = plan(sig(confidence=0.1), FLAT, cfg, NOW, None, 0)
    assert p.decision == HOLD and "confidence" in p.reason


def test_buy_orders_configured_size(cfg):
    p = plan(sig("BUY"), FLAT, cfg, NOW, None, 0)
    assert (p.decision, p.side, p.quantity) == (ORDER, "BUY", 2)


def test_buy_is_capped_by_max_position(cfg):
    p = plan(sig("BUY"), PositionView(4, False), cfg, NOW, None, 0)
    assert (p.decision, p.quantity) == (ORDER, 1)
    assert plan(sig("BUY"), PositionView(5, False), cfg, NOW, None, 0).decision == SKIP


def test_long_only_sell_with_nothing_held_skips(cfg):
    p = plan(sig("SELL"), FLAT, cfg, NOW, None, 0)
    assert p.decision == SKIP and "long-only" in p.reason


def test_long_only_sell_never_goes_below_zero(cfg):
    p = plan(sig("SELL"), PositionView(1, False), cfg, NOW, None, 0)
    assert (p.decision, p.side, p.quantity) == (ORDER, "SELL", 1)


def test_short_mode_sells_into_short_up_to_limit(monkeypatch):
    s = with_env(monkeypatch, STRATEGY_ALLOW_SHORT="true", STRATEGY_ORDER_QUANTITY=2, STRATEGY_MAX_POSITION=5)
    p = plan(sig("SELL"), FLAT, s, NOW, None, 0)
    assert (p.decision, p.side, p.quantity) == (ORDER, "SELL", 2)
    assert plan(sig("SELL"), PositionView(-4, False), s, NOW, None, 0).quantity == 1
    p = plan(sig("SELL"), PositionView(-5, False), s, NOW, None, 0)
    assert p.decision == SKIP and "max short" in p.reason


def test_fail_closed_and_kill_switch(cfg):
    p = plan(sig("BUY"), None, cfg, NOW, None, 0)
    assert p.decision == SKIP and "fail-closed" in p.reason
    p = plan(sig("BUY"), PositionView(0, True), cfg, NOW, None, 0)
    assert p.decision == SKIP and "kill switch" in p.reason


def test_cooldown_and_hourly_cap(cfg):
    recent = NOW - timedelta(seconds=60)
    p = plan(sig("BUY"), FLAT, cfg, NOW, recent, 1)
    assert p.decision == SKIP and "cooldown" in p.reason
    old = NOW - timedelta(seconds=cfg.strategy_cooldown_seconds + 1)
    assert plan(sig("BUY"), FLAT, cfg, NOW, old, 1).decision == ORDER
    p = plan(sig("BUY"), FLAT, cfg, NOW, None, cfg.strategy_max_orders_per_hour)
    assert p.decision == SKIP and "cap" in p.reason


def test_settings_validation(monkeypatch):
    with pytest.raises(ValueError):
        with_env(monkeypatch, STRATEGY_SYMBOLS="DOGE-USD")
    monkeypatch.setenv("STRATEGY_SYMBOLS", "BTC-USD")
    with pytest.raises(ValueError):
        with_env(monkeypatch, STRATEGY_ENABLED="maybe")
    monkeypatch.setenv("STRATEGY_ENABLED", "false")
    with pytest.raises(ValueError):
        with_env(monkeypatch, STRATEGY_ORDER_QUANTITY=10, STRATEGY_MAX_POSITION=5)


# ---------- runner ----------


class FakePositions:
    def __init__(self, view: PositionView | None = FLAT) -> None:
        self.view = view
        self.calls = 0

    def get(self, symbol: str) -> PositionView | None:
        self.calls += 1
        return self.view


class FakeOrders:
    def __init__(self, result: OrderResult | None = None) -> None:
        self.result = result or OrderResult("ACCEPTED", "filled 2", 2)
        self.sent: list[tuple] = []

    def market_order(self, order_id: str, symbol: str, side: str, quantity: int) -> OrderResult:
        self.sent.append((order_id, symbol, side, quantity))
        return self.result


def make_runner(settings, positions=None, orders=None, clock=lambda: NOW):
    store = HistoryStore(":memory:")
    return StrategyRunner(settings, store, positions or FakePositions(), orders or FakeOrders(), clock=clock), store


def test_runner_places_order_and_records_it(cfg):
    orders = FakeOrders()
    runner, store = make_runner(cfg, orders=orders)
    [d] = runner.run_cycle({"BTC-USD": sig("BUY")}, dry_run=False)
    assert d["decision"] == ORDER and d["order_result"] == "ACCEPTED" and d["filled_qty"] == 2
    order_id, symbol, side, qty = orders.sent[0]
    assert order_id.isdigit() and int(order_id) > 0 and (symbol, side, qty) == ("BTC-USD", "BUY", 2)
    assert store.decisions("BTC-USD", 10)[0]["order_id"] == order_id


def test_dry_run_sends_nothing(cfg):
    orders = FakeOrders()
    runner, store = make_runner(cfg, orders=orders)
    [d] = runner.run_cycle({"BTC-USD": sig("BUY")}, dry_run=True)
    assert d["decision"] == DRY_RUN and "dry run" in d["reason"] and orders.sent == []
    # Dry runs do not start a cooldown.
    assert store.last_order_time("BTC-USD") is None


def test_second_cycle_hits_cooldown(cfg):
    orders = FakeOrders()
    runner, _ = make_runner(cfg, orders=orders)
    runner.run_cycle({"BTC-USD": sig("BUY")}, dry_run=False)
    [d] = runner.run_cycle({"BTC-USD": sig("BUY")}, dry_run=False)
    assert d["decision"] == SKIP and "cooldown" in d["reason"] and len(orders.sent) == 1


def test_hold_does_not_read_position(cfg):
    positions = FakePositions()
    runner, _ = make_runner(cfg, positions=positions)
    [d] = runner.run_cycle({"BTC-USD": sig("HOLD")}, dry_run=False)
    assert d["decision"] == HOLD and positions.calls == 0


def test_rejected_order_is_recorded_with_reason(cfg):
    orders = FakeOrders(OrderResult("REJECTED", "symbol BTC-USD halted: loss limit breached"))
    runner, _ = make_runner(cfg, orders=orders)
    [d] = runner.run_cycle({"BTC-USD": sig("BUY")}, dry_run=False)
    assert d["order_result"] == "REJECTED" and "halted" in d["order_detail"]


def test_order_ids_are_unique(cfg):
    runner, _ = make_runner(cfg)
    ids = {runner.new_order_id() for _ in range(500)}
    assert len(ids) == 500


def test_override_signal_shape():
    o = override_signal("BTC-USD", "SELL", NOW)
    assert o["status"] == "OK" and o["signal"] == "SELL" and o["confidence"] == 1.0 and o["model_used"] == "override"


# ---------- durable store ----------


def test_insert_matches_field_list():
    from app.store import _INSERT_DECISION, DECISION_FIELDS

    cols = _INSERT_DECISION.split("(", 1)[1].split(")", 1)[0]
    assert tuple(c.strip() for c in cols.split(",")) == DECISION_FIELDS


def test_signal_and_decision_history_survive_restart(tmp_path, cfg):
    path = str(tmp_path / "data" / "signals.db")
    store = HistoryStore(path)
    store.add_signal({"symbol": "BTC-USD", "generated_at": "2026-12-28T12:00:00Z", "status": "OK", "signal": "BUY"})
    store.add_decision({"created_at": "2026-12-28T12:00:01Z", "symbol": "BTC-USD", "decision": "HOLD", "reason": "x"})
    store.close()

    reopened = HistoryStore(path)
    assert reopened.signals("BTC-USD", 10)[0]["signal"] == "BUY"
    assert reopened.decisions(None, 10)[0]["decision"] == "HOLD"


def test_store_prunes_old_rows():
    store = HistoryStore(":memory:", retention_days=1)
    store.add_signal({"symbol": "BTC-USD", "generated_at": "2026-12-01T00:00:00Z", "status": "OK", "signal": "BUY"})
    store.add_signal({"symbol": "BTC-USD", "generated_at": "2026-12-28T12:00:00Z", "status": "OK", "signal": "SELL"})
    store.prune(NOW)
    assert [s["signal"] for s in store.signals("BTC-USD", 10)] == ["SELL"]


def test_service_history_uses_store_newest_first(settings):
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(200))))
    svc.store = HistoryStore(":memory:")
    svc.score("BTC-USD")
    svc.score("BTC-USD")
    hist = svc.history("BTC-USD", 10)
    assert len(hist) == 2 and hist[0]["symbol"] == "BTC-USD"


# ---------- HTTP clients ----------


def test_position_reader_paths():
    def handler(request: httpx.Request) -> httpx.Response:
        sym = request.url.path.rsplit("/", 1)[-1]
        if sym == "BTC-USD":
            return httpx.Response(200, json={"net_quantity": 3, "risk_status": "ACTIVE"})
        if sym == "ETH-USD":
            return httpx.Response(404, json={})
        if sym == "SOL-USD":
            return httpx.Response(200, json={"net_quantity": 0, "risk_status": "KILLED"})
        return httpx.Response(500)

    r = PositionReader("http://pos", 1.0, transport=httpx.MockTransport(handler))
    assert r.get("BTC-USD") == PositionView(3, False)
    assert r.get("ETH-USD") == PositionView(0, False)
    assert r.get("SOL-USD") == PositionView(0, True)
    assert r.get("XRP-USD") is None


def test_position_reader_unreachable_is_none():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    assert PositionReader("http://pos", 1.0, transport=httpx.MockTransport(handler)).get("BTC-USD") is None


def _sender(handler) -> OrderSender:
    return OrderSender("http://exec", 1.0, retries=1, transport=httpx.MockTransport(handler))


def test_order_sender_sends_strategy_market_order():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        seen.update(json.loads(request.content))
        return httpx.Response(200, json={"accepted": True, "fills": [{"quantity": 1}, {"quantity": 1}]})

    res = _sender(handler).market_order("123", "BTC-USD", "BUY", 2)
    assert res == OrderResult("ACCEPTED", "filled 2", 2)
    assert seen == {
        "order_id": "123",
        "symbol": "BTC-USD",
        "side": "BUY",
        "type": "MARKET",
        "quantity": 2,
        "source": "STRATEGY",
    }


def test_order_sender_results():
    def respond(code, body):
        return _sender(lambda req: httpx.Response(code, json=body)).market_order("1", "BTC-USD", "BUY", 1)

    assert respond(400, {"error": "order quantity 1001 exceeds max 1000"}).result == "REJECTED"
    assert respond(200, {"accepted": False, "reject_reason": "no liquidity"}).detail == "no liquidity"
    assert respond(409, {"error": "order_id already exists: 1"}).result == "REJECTED"
    assert respond(503, {"error": "engine unavailable"}).result == "ERROR"


def test_order_sender_retry_reuses_id_and_duplicate_means_placed():
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request.content)
        if len(calls) == 1:
            raise httpx.ReadTimeout("slow")
        return httpx.Response(409, json={"error": "order_id already exists: 7"})

    res = _sender(handler).market_order("7", "BTC-USD", "BUY", 1)
    assert res.result == "ACCEPTED" and len(calls) == 2 and calls[0] == calls[1]


def test_order_sender_unreachable_is_error():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    assert _sender(handler).market_order("1", "BTC-USD", "BUY", 1).result == "ERROR"


# ---------- API ----------


def make_client(monkeypatch, positions=None, orders=None, **env):
    base = {"SIGNAL_SYMBOLS": "BTC-USD,ETH-USD", "STRATEGY_SYMBOLS": "BTC-USD", **env}
    settings = with_env(monkeypatch, **base)
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(200))))
    svc.store = HistoryStore(":memory:")
    positions = positions or FakePositions()
    orders = orders or FakeOrders()
    runner = StrategyRunner(settings, svc.store, positions, orders, clock=lambda: NOW)
    return TestClient(create_app(svc, runner, run_scheduler=False)), orders


def test_status_shows_off_and_long_only(monkeypatch):
    client, _ = make_client(monkeypatch)
    with client:
        body = client.get("/api/strategy/status").json()
        assert body["enabled"] is False and body["mode"] == "LONG_ONLY" and body["symbols"] == ["BTC-USD"]
        assert client.get("/health").json()["strategy_enabled"] is False


def test_run_once_when_disabled_is_dry_run_and_live_is_refused(monkeypatch):
    orders = FakeOrders()
    client, _ = make_client(monkeypatch, orders=orders)
    with client:
        r = client.post("/api/strategy/run-once")
        assert r.status_code == 200 and r.json()[0]["decision"] in (HOLD, SKIP, DRY_RUN)
        r = client.post("/api/strategy/run-once?dry_run=false")
        assert r.status_code == 409 and r.json()["error"] == "strategy_disabled"
        assert orders.sent == []
        assert client.get("/api/strategy/decisions?limit=5").json()


def test_override_needs_test_hooks(monkeypatch):
    client, _ = make_client(monkeypatch)
    with client:
        r = client.post("/api/strategy/run-once?signal_override=BUY")
        assert r.status_code == 403
        assert client.post("/api/strategy/run-once?signal_override=MOON").status_code == 422


def test_override_with_hooks_places_strategy_order(monkeypatch):
    orders = FakeOrders()
    client, _ = make_client(monkeypatch, orders=orders, STRATEGY_ENABLED="true", STRATEGY_TEST_HOOKS="true")
    with client:
        [d] = client.post("/api/strategy/run-once?signal_override=BUY").json()
        assert d["decision"] == ORDER and d["model_used"] == "override" and len(orders.sent) == 1
        [d] = client.post("/api/strategy/run-once?signal_override=SELL").json()
        assert d["decision"] == SKIP and "cooldown" in d["reason"]
        rows = client.get("/api/strategy/decisions?symbol=btc-usd").json()
        assert [r["decision"] for r in rows] == [SKIP, ORDER]


def test_scheduler_skips_runner_when_auto_run_off(monkeypatch):
    import asyncio

    from app import main

    settings = with_env(monkeypatch, STRATEGY_ENABLED="true", STRATEGY_AUTO_RUN="false")
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(200))))
    orders = FakeOrders()
    runner = StrategyRunner(settings, HistoryStore(":memory:"), FakePositions(), orders, clock=lambda: NOW)
    calls = []
    monkeypatch.setattr(runner, "run_cycle", lambda *a: calls.append(a))

    async def one_pass():
        task = asyncio.create_task(main._scheduler(svc, runner))
        await asyncio.sleep(1.0)
        task.cancel()

    asyncio.run(one_pass())
    assert calls == []


def test_scheduler_runs_runner_when_enabled(monkeypatch):
    import asyncio

    from app import main

    settings = with_env(monkeypatch, STRATEGY_ENABLED="true")
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(200))))
    runner = StrategyRunner(settings, HistoryStore(":memory:"), FakePositions(), FakeOrders(), clock=lambda: NOW)
    calls = []
    monkeypatch.setattr(runner, "run_cycle", lambda signals, dry_run: calls.append((set(signals), dry_run)))

    async def one_pass():
        task = asyncio.create_task(main._scheduler(svc, runner))
        await asyncio.sleep(1.0)
        task.cancel()

    asyncio.run(one_pass())
    assert calls and calls[0] == ({"BTC-USD", "ETH-USD"}, False)
