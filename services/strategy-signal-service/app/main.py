"""FastAPI routes for the strategy-signal service (port 8084). Routes only; logic is in service.py
(signals) and strategy.py (the Phase 7 runner)."""

from __future__ import annotations

import asyncio
import contextlib
import hmac
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable

from fastapi import FastAPI, Query, Request, Response
from fastapi.responses import JSONResponse

from . import telemetry
from .cache import SignalCache, redis_client
from .clients.market_data import MarketDataClient
from .clients.trading import OrderSender, PositionReader
from .config import Settings
from .resilience import CircuitBreaker
from .service import SignalService
from .store import HistoryStore
from .strategy import StrategyRunner, override_signal

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("strategy-signal-service")


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": code, "message": message})


def _breaker(name: str, settings: Settings) -> CircuitBreaker:
    return CircuitBreaker(name, settings.circuit_failure_threshold, settings.circuit_open_seconds)


def build_service(settings: Settings, store: HistoryStore | None = None) -> SignalService:
    market = MarketDataClient(
        settings.market_data_url,
        settings.http_timeout_seconds,
        settings.http_retries,
        breaker=_breaker("market-data", settings),
    )
    cache = SignalCache(redis_client(settings.redis_host, settings.redis_port), settings.redis_ttl_seconds)
    return SignalService(settings, market, cache, store=store)


def build_runner(settings: Settings, store: HistoryStore) -> StrategyRunner:
    token = settings.internal_token
    positions = PositionReader(
        settings.position_url,
        settings.trading_timeout_seconds,
        internal_token=token,
        breaker=_breaker("position-service", settings),
    )
    orders = OrderSender(
        settings.execution_url,
        settings.trading_timeout_seconds,
        internal_token=token,
        breaker=_breaker("execution-service", settings),
    )
    return StrategyRunner(settings, store, positions, orders)


def create_app(
    service: SignalService | None = None,
    runner: StrategyRunner | None = None,
    run_scheduler: bool = True,
) -> FastAPI:
    if service is None:
        settings = Settings()
        store = HistoryStore(settings.db_path, settings.retention_days)
        service = build_service(settings, store)
        runner = runner or build_runner(settings, store)
    svc = service
    strat = runner

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        task = None
        if run_scheduler:
            task = asyncio.create_task(_scheduler(svc, strat))
        try:
            yield
        finally:
            if task:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    app = FastAPI(title="LedgerBull strategy-signal-service", version="1.2.0", lifespan=lifespan)
    expected_token = svc.settings.internal_token.encode()
    if not expected_token:
        log.warning("INTERNAL_SERVICE_TOKEN is empty: /api/** is open to any caller (dev only)")

    # Phase 10: breaker states read at scrape time.
    def _breaker_states() -> list[tuple[str, str]]:
        out = []
        for name, client in (
            ("market-data", svc.market_data),
            ("position-service", strat.positions if strat else None),
            ("execution-service", strat.orders if strat else None),
        ):
            if client is not None and hasattr(client, "breaker"):
                out.append((name, str(client.breaker.snapshot()["state"])))
        return out

    telemetry.BREAKERS.source = _breaker_states

    @app.middleware("http")
    async def internal_token_guard(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        # Phase 8: only the gateway (which adds the token) may call /api/**. /health stays open.
        if expected_token and request.url.path.startswith("/api/"):
            given = request.headers.get("x-internal-token", "").encode()
            if not hmac.compare_digest(given, expected_token):
                return JSONResponse(status_code=401, content={"error": "missing or invalid internal token"})
        return await call_next(request)

    @app.middleware("http")
    async def observe(request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        # Phase 10: one SERVER span (continuing the caller's traceparent) and request metrics.
        started = time.perf_counter()
        span = telemetry.start_server_span(request.method, request.url.path, dict(request.headers))
        status = 500
        try:
            with telemetry.trace.use_span(span, end_on_exit=False):
                response = await call_next(request)
            status = response.status_code
            return response
        finally:
            route = getattr(request.scope.get("route"), "path", None) or "unmatched"
            span.update_name(f"{request.method} {route}")
            span.set_attribute("http.route", route)
            telemetry.end_server_span(span, status)
            if route != "/metrics":
                telemetry.observe_request(route, request.method, status, time.perf_counter() - started)

    @app.get("/metrics")
    def metrics() -> Response:
        body, content_type = telemetry.metrics_response()
        return Response(content=body, media_type=content_type)

    @app.get("/health")
    def health() -> dict[str, object]:
        first = svc.symbols[0]
        md_ok = svc.market_data.reachable(first)
        models = svc.model_info()
        return {
            "status": "UP",
            "market_data_reachable": md_ok,
            "redis_reachable": svc.cache.healthy(),
            "symbols": list(svc.symbols),
            "models_trained": {s: r is not None for s, r in models.items()},
            "history_store": svc.store is not None,
            "strategy_enabled": bool(strat and strat.enabled),
            # Phase 9: breaker states for outbound calls.
            "circuits": {
                name: client.breaker.snapshot()
                for name, client in (
                    ("market-data", svc.market_data),
                    ("position-service", strat.positions if strat else None),
                    ("execution-service", strat.orders if strat else None),
                )
                if client is not None and hasattr(client, "breaker")
            },
        }

    @app.get("/api/signals")
    def all_signals() -> list[dict[str, object]]:
        return [svc.latest(s) or svc.score(s) for s in svc.symbols]

    @app.get("/api/signals/model")
    def model() -> dict[str, object]:
        return svc.model_info()

    @app.get("/api/signals/{symbol}", response_model=None)
    def one_signal(symbol: str) -> dict[str, object] | JSONResponse:
        sym = symbol.upper()
        if sym not in svc.symbols:
            return _error(404, "unknown_symbol", f"{sym} is not in SIGNAL_SYMBOLS")
        return svc.latest(sym) or svc.score(sym)

    @app.get("/api/signals/{symbol}/history", response_model=None)
    def signal_history(symbol: str, limit: int = Query(50, ge=1, le=500)) -> list[dict[str, object]] | JSONResponse:
        sym = symbol.upper()
        if sym not in svc.symbols:
            return _error(404, "unknown_symbol", f"{sym} is not in SIGNAL_SYMBOLS")
        return svc.history(sym, limit)

    # ---------- Phase 7: strategy runner ----------

    @app.get("/api/strategy/status", response_model=None)
    def strategy_status() -> dict[str, object] | JSONResponse:
        if strat is None:
            return _error(503, "strategy_not_configured", "no strategy runner in this process")
        return strat.status()

    @app.get("/api/strategy/decisions", response_model=None)
    def strategy_decisions(
        symbol: str | None = None, limit: int = Query(50, ge=1, le=500)
    ) -> list[dict[str, object]] | JSONResponse:
        if strat is None:
            return _error(503, "strategy_not_configured", "no strategy runner in this process")
        return strat.store.decisions(symbol.upper() if symbol else None, limit)

    @app.post("/api/strategy/run-once", response_model=None)
    def strategy_run_once(
        dry_run: bool | None = None,
        signal_override: str | None = Query(None, pattern="^(BUY|SELL|HOLD)$"),
    ) -> list[dict[str, object]] | JSONResponse:
        if strat is None:
            return _error(503, "strategy_not_configured", "no strategy runner in this process")
        effective_dry_run = (not strat.enabled) if dry_run is None else dry_run
        if not effective_dry_run and not strat.enabled:
            return _error(409, "strategy_disabled", "set STRATEGY_ENABLED=true to send real orders")
        if signal_override is not None and not strat.settings.strategy_test_hooks:
            return _error(403, "test_hooks_disabled", "signal_override needs STRATEGY_TEST_HOOKS=true")
        if signal_override is not None:
            now = strat.now()
            signals = {s: override_signal(s, signal_override, now) for s in strat.settings.strategy_symbols}
        else:
            signals = {s: svc.score(s) for s in strat.settings.strategy_symbols}
        decisions = strat.run_cycle(signals, dry_run=effective_dry_run)
        telemetry.record_decisions(decisions)
        return decisions

    return app


async def _scheduler(svc: SignalService, runner: StrategyRunner | None) -> None:
    while True:
        try:
            results = await asyncio.to_thread(svc.score_all)
            if runner is not None and runner.enabled and runner.settings.strategy_auto_run:
                by_symbol = {r["symbol"]: r for r in results}
                decisions = await asyncio.to_thread(_traced_cycle, runner, by_symbol)
                telemetry.record_decisions(decisions)
        except Exception:  # keep the loop alive; each failure is logged
            log.exception("scoring or strategy run failed")
        await asyncio.sleep(svc.settings.score_interval_seconds)


def _traced_cycle(runner: StrategyRunner, signals: dict[str, dict[str, object] | None]) -> list[dict[str, object]]:
    # A timer run has no caller, so it starts its own trace; order calls inside it are child spans.
    with telemetry.tracer.start_as_current_span("strategy.run_cycle"):
        return runner.run_cycle(signals, False)


def app_factory() -> FastAPI:
    # Phase 10: traces to Tempo and JSON logs for Loki, only in the real process (not in tests).
    telemetry.setup_tracing()
    telemetry.setup_json_logs()
    return create_app()
