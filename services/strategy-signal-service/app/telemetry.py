"""Phase 10 observability for the strategy-signal service.

- Metrics: Prometheus text at GET /metrics (own registry, so tests can build many apps).
- Traces: OpenTelemetry spans exported over OTLP/HTTP to Tempo. The incoming W3C
  `traceparent` header is continued, and outgoing httpx calls carry it on, so one trace runs
  gateway -> signal service -> execution / position.
- Logs: optional JSON lines file (LOG_JSON_FILE) with trace_id and span_id on every line,
  picked up by Grafana Alloy and stored in Loki.

Tracing is only switched on by setup_tracing() (called from app_factory, not in tests).
"""

from __future__ import annotations

import json
import logging
import os
import time
from collections.abc import Callable, Iterable

import httpx
from opentelemetry import propagate, trace
from opentelemetry.trace import SpanKind, Status, StatusCode
from prometheus_client import CONTENT_TYPE_LATEST, CollectorRegistry, Counter, Histogram, generate_latest
from prometheus_client.core import GaugeMetricFamily

SERVICE_NAME = "strategy-signal-service"
tracer = trace.get_tracer(SERVICE_NAME)

REGISTRY = CollectorRegistry()

HTTP_REQUESTS = Counter(
    "ledgerbull_http_requests",
    "HTTP requests served, by route template and status code.",
    ["route", "method", "status"],
    registry=REGISTRY,
)
HTTP_LATENCY = Histogram(
    "ledgerbull_http_request_duration_seconds",
    "HTTP request time, by route template.",
    ["route", "method"],
    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5),
    registry=REGISTRY,
)
SIGNALS = Counter(
    "ledgerbull_signals",
    "Signals scored, by symbol and result (BUY, SELL, HOLD or UNAVAILABLE).",
    ["symbol", "result"],
    registry=REGISTRY,
)
STRATEGY_DECISIONS = Counter(
    "ledgerbull_strategy_decisions",
    "Strategy runner decisions, by decision (ORDER, HOLD, SKIP, DRY_RUN) and order result.",
    ["decision", "order_result"],
    registry=REGISTRY,
)

BREAKER_STATE_VALUE = {"CLOSED": 0, "OPEN": 1, "HALF_OPEN": 2}


class _BreakerCollector:
    """Reads breaker states when Prometheus scrapes (0 CLOSED, 1 OPEN, 2 HALF_OPEN)."""

    def __init__(self) -> None:
        self.source: Callable[[], Iterable[tuple[str, str]]] = lambda: ()

    def collect(self) -> Iterable[GaugeMetricFamily]:
        g = GaugeMetricFamily(
            "ledgerbull_breaker_state", "Circuit breaker state: 0 CLOSED, 1 OPEN, 2 HALF_OPEN.", labels=["name"]
        )
        for name, state in self.source():
            g.add_metric([name], BREAKER_STATE_VALUE.get(state, -1))
        yield g


BREAKERS = _BreakerCollector()
REGISTRY.register(BREAKERS)


def metrics_response() -> tuple[bytes, str]:
    return generate_latest(REGISTRY), CONTENT_TYPE_LATEST


def record_signal(result: dict[str, object]) -> None:
    status = str(result.get("status") or "UNAVAILABLE")
    value = result.get("signal") if status == "OK" else "UNAVAILABLE"
    SIGNALS.labels(str(result.get("symbol", "?")), str(value or "UNAVAILABLE")).inc()


def record_decisions(decisions: Iterable[dict[str, object]]) -> None:
    for d in decisions:
        STRATEGY_DECISIONS.labels(str(d.get("decision", "?")), str(d.get("order_result") or "NONE")).inc()


def observe_request(route: str, method: str, status: int, seconds: float) -> None:
    HTTP_REQUESTS.labels(route, method, str(status)).inc()
    HTTP_LATENCY.labels(route, method).observe(seconds)


# ---------- tracing ----------


def setup_tracing(endpoint: str | None = None) -> bool:
    """Send spans to Tempo over OTLP/HTTP. Off when OTEL_SDK_DISABLED=true. Returns True if on."""
    if os.environ.get("OTEL_SDK_DISABLED", "").lower() == "true":
        return False
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor

    url = endpoint or os.environ.get("OTLP_TRACES_URL", "http://localhost:4318/v1/traces")
    provider = TracerProvider(resource=Resource.create({"service.name": SERVICE_NAME}))
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=url, timeout=2)))
    trace.set_tracer_provider(provider)
    logging.getLogger(SERVICE_NAME).info("tracing on: spans go to %s", url)
    return True


def start_server_span(method: str, route: str, headers: dict[str, str]) -> trace.Span:
    """A SERVER span that continues the caller's trace (W3C traceparent) if there is one."""
    ctx = propagate.extract(headers)
    return tracer.start_span(f"{method} {route}", context=ctx, kind=SpanKind.SERVER, attributes={
        "http.request.method": method,
        "http.route": route,
    })


def end_server_span(span: trace.Span, status: int) -> None:
    span.set_attribute("http.response.status_code", status)
    if status >= 500:
        span.set_status(Status(StatusCode.ERROR))
    span.end()


class TracingTransport(httpx.BaseTransport):
    """Wraps an httpx transport: one CLIENT span per call, and the W3C traceparent of that span
    is sent downstream, so execution / position continue the same trace."""

    def __init__(self, inner: httpx.BaseTransport | None = None) -> None:
        self._inner = inner or httpx.HTTPTransport()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        with tracer.start_as_current_span(
            f"{request.method} {request.url.path}",
            kind=SpanKind.CLIENT,
            attributes={"http.request.method": request.method, "server.address": request.url.host or ""},
        ) as span:
            carrier: dict[str, str] = {}
            propagate.inject(carrier)
            for k, v in carrier.items():
                request.headers[k] = v
            response = self._inner.handle_request(request)
            span.set_attribute("http.response.status_code", response.status_code)
            if response.status_code >= 500:
                span.set_status(Status(StatusCode.ERROR))
            return response

    def close(self) -> None:
        self._inner.close()


# ---------- JSON logs with trace ids ----------


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        span = trace.get_current_span().get_span_context()
        doc: dict[str, object] = {
            "@timestamp": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(record.created))
            + f".{int(record.msecs):03d}Z",
            "log.level": record.levelname,
            "log.logger": record.name,
            "service.name": SERVICE_NAME,
            "message": record.getMessage(),
        }
        if span.is_valid:
            doc["traceId"] = format(span.trace_id, "032x")
            doc["spanId"] = format(span.span_id, "016x")
        if record.exc_info:
            doc["error.stack_trace"] = self.formatException(record.exc_info)
        return json.dumps(doc, ensure_ascii=False)


def setup_json_logs(path: str | None = None) -> bool:
    target = path or os.environ.get("LOG_JSON_FILE", "")
    if not target:
        return False
    os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
    handler = logging.FileHandler(target, encoding="utf-8")
    handler.setFormatter(JsonFormatter())
    logging.getLogger().addHandler(handler)
    return True
