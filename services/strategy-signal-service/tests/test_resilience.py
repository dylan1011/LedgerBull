from __future__ import annotations

import httpx
import pytest

from app.clients.market_data import MarketDataClient, MarketDataUnavailable
from app.clients.trading import OrderSender, PositionReader
from app.resilience import CLOSED, HALF_OPEN, OPEN, CircuitBreaker


class Clock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def test_breaker_opens_after_consecutive_failures_and_fails_fast():
    clock = Clock()
    b = CircuitBreaker("x", failure_threshold=3, open_seconds=10, clock=clock)
    for _ in range(2):
        assert b.allow()
        b.record_failure()
    assert b.state == CLOSED
    b.allow()
    b.record_failure()
    assert b.state == OPEN
    assert not b.allow()
    assert b.snapshot()["rejected_calls"] == 1


def test_success_resets_the_failure_count():
    b = CircuitBreaker("x", failure_threshold=3)
    b.record_failure()
    b.record_failure()
    b.record_success()
    b.record_failure()
    b.record_failure()
    assert b.state == CLOSED


def test_half_open_allows_exactly_one_trial():
    clock = Clock()
    b = CircuitBreaker("x", failure_threshold=1, open_seconds=10, clock=clock)
    b.record_failure()
    clock.t += 10
    assert b.state == HALF_OPEN
    assert b.allow()
    assert not b.allow()  # second caller waits for the trial result


def test_half_open_trial_success_closes_and_failure_reopens():
    clock = Clock()
    b = CircuitBreaker("x", failure_threshold=1, open_seconds=5, clock=clock)
    b.record_failure()
    clock.t += 5
    b.allow()
    b.record_success()
    assert b.state == CLOSED

    b.record_failure()
    clock.t += 5
    b.allow()
    b.record_failure()
    assert b.state == OPEN
    clock.t += 4
    assert not b.allow()


def _md(handler, breaker):
    return MarketDataClient(
        "http://md", 1.0, retries=1, transport=httpx.MockTransport(handler), sleep=lambda s: None, breaker=breaker
    )


def test_market_data_outage_opens_breaker_then_no_more_http_calls():
    calls = []

    def handler(request):
        calls.append(1)
        raise httpx.ConnectError("refused")

    b = CircuitBreaker("market-data", failure_threshold=2, open_seconds=60)
    md = _md(handler, b)
    for _ in range(2):
        with pytest.raises(MarketDataUnavailable):
            md.history("BTC-USD", 60)
    assert b.state == OPEN
    before = len(calls)
    with pytest.raises(MarketDataUnavailable, match="circuit open"):
        md.history("BTC-USD", 60)
    assert len(calls) == before


def test_market_data_404_is_not_an_outage():
    b = CircuitBreaker("market-data", failure_threshold=1)
    md = _md(lambda r: httpx.Response(404, json={}), b)
    for _ in range(3):
        with pytest.raises(MarketDataUnavailable):
            md.history("BTC-USD", 60)
    assert b.state == CLOSED


def test_backoff_is_exponential_with_jitter():
    lo = MarketDataClient("http://md", rand=lambda: 0.0)
    hi = MarketDataClient("http://md", rand=lambda: 1.0)
    assert lo._backoff(0) == pytest.approx(0.1)
    assert hi._backoff(0) == pytest.approx(0.2)
    assert hi._backoff(2) == pytest.approx(0.8)


def test_order_sender_open_circuit_sends_nothing():
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(503, json={"error": "matching engine unreachable"})

    b = CircuitBreaker("execution-service", failure_threshold=2, open_seconds=60)
    sender = OrderSender("http://exec", 1.0, retries=0, transport=httpx.MockTransport(handler), breaker=b)
    assert sender.market_order("1", "BTC-USD", "BUY", 1).result == "ERROR"
    assert sender.market_order("2", "BTC-USD", "BUY", 1).result == "ERROR"
    res = sender.market_order("3", "BTC-USD", "BUY", 1)
    assert res.result == "ERROR" and "circuit open" in res.detail
    assert len(calls) == 2


def test_order_sender_reject_is_not_an_outage():
    b = CircuitBreaker("execution-service", failure_threshold=1)
    sender = OrderSender(
        "http://exec", 1.0, transport=httpx.MockTransport(lambda r: httpx.Response(400, json={"error": "x"})), breaker=b
    )
    for i in range(3):
        assert sender.market_order(str(i), "BTC-USD", "BUY", 1).result == "REJECTED"
    assert b.state == CLOSED


def test_position_reader_open_circuit_means_unknown_position():
    b = CircuitBreaker("position-service", failure_threshold=1, open_seconds=60)
    reader = PositionReader(
        "http://pos", 1.0, transport=httpx.MockTransport(lambda r: httpx.Response(500)), breaker=b
    )
    assert reader.get("BTC-USD") is None
    assert b.state == OPEN
    assert reader.get("BTC-USD") is None


def test_runner_skips_fail_closed_when_position_circuit_open(monkeypatch):
    from app.config import Settings
    from app.store import HistoryStore
    from app.strategy import SKIP, StrategyRunner

    from .conftest import NOW
    from .test_strategy import FakeOrders, sig

    monkeypatch.setenv("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")
    monkeypatch.setenv("STRATEGY_SYMBOLS", "BTC-USD")
    b = CircuitBreaker("position-service", failure_threshold=1, open_seconds=60)
    b.record_failure()
    reader = PositionReader("http://pos", 1.0, transport=httpx.MockTransport(lambda r: httpx.Response(200)), breaker=b)
    orders = FakeOrders()
    runner = StrategyRunner(Settings(), HistoryStore(":memory:"), reader, orders, clock=lambda: NOW)
    [d] = runner.run_cycle({"BTC-USD": sig("BUY")}, dry_run=False)
    assert d["decision"] == SKIP and "fail-closed" in d["reason"] and orders.sent == []
