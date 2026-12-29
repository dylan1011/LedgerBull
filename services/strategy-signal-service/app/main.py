"""FastAPI routes for the strategy-signal service (port 8084). Routes only; logic is in service.py."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncIterator

from fastapi import FastAPI, Query
from fastapi.responses import JSONResponse

from .cache import SignalCache, redis_client
from .clients.market_data import MarketDataClient
from .config import Settings
from .service import SignalService

logging.basicConfig(level=logging.INFO, format="%(message)s")
log = logging.getLogger("strategy-signal-service")


def _error(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": code, "message": message})


def build_service(settings: Settings) -> SignalService:
    market = MarketDataClient(settings.market_data_url, settings.http_timeout_seconds, settings.http_retries)
    cache = SignalCache(redis_client(settings.redis_host, settings.redis_port), settings.redis_ttl_seconds)
    return SignalService(settings, market, cache)


def create_app(service: SignalService | None = None, run_scheduler: bool = True) -> FastAPI:
    svc = service or build_service(Settings())

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        task = None
        if run_scheduler:
            task = asyncio.create_task(_scheduler(svc))
        try:
            yield
        finally:
            if task:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    app = FastAPI(title="LedgerBull strategy-signal-service", version="1.0.0", lifespan=lifespan)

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

    return app


async def _scheduler(svc: SignalService) -> None:
    while True:
        try:
            await asyncio.to_thread(svc.score_all)
        except Exception:  # keep the loop alive; each failure is logged
            log.exception("scoring run failed")
        await asyncio.sleep(svc.settings.score_interval_seconds)


def app_factory() -> FastAPI:
    return create_app()
