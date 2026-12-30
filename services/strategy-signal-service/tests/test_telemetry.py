"""Phase 10: metrics endpoint, trace propagation through outgoing calls, JSON logs with trace ids."""

from __future__ import annotations

import json
import logging

import httpx
import pytest
from fastapi.testclient import TestClient
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app import telemetry
from app.clients.trading import OrderSender
from app.main import create_app

from .conftest import FakeMarketData, make_service, momentum_series, ticks_from_prices

EXPORTER = InMemorySpanExporter()


@pytest.fixture(scope="module", autouse=True)
def tracer_provider():
    # The global provider can be set once per process; the app's tracer is a proxy that follows it.
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(EXPORTER))
    trace.set_tracer_provider(provider)
    yield


@pytest.fixture(autouse=True)
def clear_spans():
    EXPORTER.clear()


def _client(monkeypatch, token: str = "tok") -> TestClient:
    monkeypatch.setenv("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")
    monkeypatch.setenv("INTERNAL_SERVICE_TOKEN", token)
    from app.config import Settings

    svc = make_service(Settings(), FakeMarketData(ticks_from_prices(momentum_series(200))))
    return TestClient(create_app(svc, run_scheduler=False))


def test_metrics_endpoint_is_open_and_counts_requests(monkeypatch):
    with _client(monkeypatch) as client:
        client.get("/health")
        client.get("/api/signals/BTC-USD", headers={"X-Internal-Token": "tok"})
        r = client.get("/metrics")
    assert r.status_code == 200
    assert r.headers["content-type"].startswith("text/plain")
    body = r.text
    assert 'ledgerbull_http_requests_total{method="GET",route="/health",status="200"}' in body
    assert 'route="/api/signals/{symbol}"' in body  # route template, not the raw path
    assert "ledgerbull_http_request_duration_seconds_bucket" in body
    assert 'ledgerbull_signals_total{result=' in body
    assert "# TYPE ledgerbull_breaker_state gauge" in body


def test_breaker_states_are_numbers():
    old = telemetry.BREAKERS.source
    telemetry.BREAKERS.source = lambda: [("market-data", "CLOSED"), ("execution-service", "OPEN"), ("x", "HALF_OPEN")]
    try:
        reg = telemetry.REGISTRY
        assert reg.get_sample_value("ledgerbull_breaker_state", {"name": "market-data"}) == 0
        assert reg.get_sample_value("ledgerbull_breaker_state", {"name": "execution-service"}) == 1
        assert reg.get_sample_value("ledgerbull_breaker_state", {"name": "x"}) == 2
    finally:
        telemetry.BREAKERS.source = old


def test_request_continues_the_callers_trace(monkeypatch):
    trace_id = "4bf92f3577b34da6a3ce929d0e0e4736"
    with _client(monkeypatch) as client:
        client.get("/health", headers={"traceparent": f"00-{trace_id}-00f067aa0ba902b7-01"})
    servers = [s for s in EXPORTER.get_finished_spans() if s.kind == trace.SpanKind.SERVER]
    assert servers, "no server span"
    assert format(servers[-1].context.trace_id, "032x") == trace_id
    assert servers[-1].name == "GET /health"


def test_outgoing_calls_carry_traceparent_and_make_client_spans():
    seen: list[str | None] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("traceparent"))
        return httpx.Response(200, json={"accepted": True, "fills": []})

    tracer = trace.get_tracer("test")
    with tracer.start_as_current_span("parent") as parent:
        OrderSender("http://exec", 1.0, transport=httpx.MockTransport(handler), internal_token="t").market_order(
            "1", "BTC-USD", "BUY", 1
        )
        parent_trace = format(parent.get_span_context().trace_id, "032x")
    assert seen and seen[0] is not None
    assert seen[0].split("-")[1] == parent_trace
    clients = [s for s in EXPORTER.get_finished_spans() if s.kind == trace.SpanKind.CLIENT]
    assert clients and clients[0].attributes["http.response.status_code"] == 200
    # the header names the client span, so execution's span hangs under it
    assert seen[0].split("-")[2] == format(clients[0].context.span_id, "016x")


def test_json_log_line_has_trace_id():
    record = logging.LogRecord("x", logging.INFO, __file__, 1, "order sent %s", ("42",), None)
    with trace.get_tracer("test").start_as_current_span("work") as span:
        line = telemetry.JsonFormatter().format(record)
        want = format(span.get_span_context().trace_id, "032x")
    doc = json.loads(line)
    assert doc["message"] == "order sent 42"
    assert doc["traceId"] == want
    assert doc["service.name"] == "strategy-signal-service"
    assert doc["log.level"] == "INFO"


def test_decisions_are_counted():
    before = telemetry.REGISTRY.get_sample_value(
        "ledgerbull_strategy_decisions_total", {"decision": "ORDER", "order_result": "ACCEPTED"}
    ) or 0
    telemetry.record_decisions([{"decision": "ORDER", "order_result": "ACCEPTED"}, {"decision": "HOLD"}])
    after = telemetry.REGISTRY.get_sample_value(
        "ledgerbull_strategy_decisions_total", {"decision": "ORDER", "order_result": "ACCEPTED"}
    )
    assert after == before + 1
