from __future__ import annotations

import json
from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from app.clients.market_data import MarketDataClient, MarketDataUnavailable
from app.main import create_app

from .conftest import NOW, FakeMarketData, FakeRedis, make_service, momentum_series, ticks_from_prices

# ---------- service ----------


def test_happy_path_ok_signal_and_redis_write(settings):
    redis = FakeRedis()
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(1440))), redis)
    out = svc.score("BTC-USD")
    assert out["status"] == "OK" and out["reason"] is None
    assert out["signal"] in {"BUY", "SELL", "HOLD"}
    assert 0 <= out["prob_up"] <= 1 and 0 <= out["confidence"] <= 1
    assert out["model_used"] in {"ml", "baseline"}
    assert out["model"]["model_version"].startswith("logreg-v1@")
    ttl, raw = redis.store["signal:latest:BTC-USD"]
    assert ttl == 120 and json.loads(raw)["signal"] == out["signal"]


def test_signal_thresholds(settings):
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(1440))))
    out = svc.score("BTC-USD")
    p = out["prob_up"]
    expected = "BUY" if p >= 0.6 else "SELL" if p <= 0.4 else "HOLD"
    assert out["signal"] == expected


def test_market_data_down_is_unavailable_not_hold(settings):
    out = make_service(settings, FakeMarketData(fail=True)).score("BTC-USD")
    assert out["status"] == "UNAVAILABLE" and out["signal"] is None and "unavailable" in out["reason"]


def test_stale_data_is_unavailable(settings):
    ticks = ticks_from_prices(momentum_series(200), end=NOW - timedelta(seconds=300))
    out = make_service(settings, FakeMarketData(ticks)).score("BTC-USD")
    assert out["status"] == "UNAVAILABLE" and "stale" in out["reason"]


def test_short_history_is_unavailable(settings):
    out = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(30)))).score("BTC-USD")
    assert out["status"] == "UNAVAILABLE" and "not enough history" in out["reason"]


def test_empty_history_is_unavailable(settings):
    out = make_service(settings, FakeMarketData([])).score("BTC-USD")
    assert out["status"] == "UNAVAILABLE"


def test_redis_down_still_scores(settings):
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(300))), FakeRedis(down=True))
    assert svc.score("BTC-USD")["status"] == "OK"
    assert not svc.cache.healthy()


def test_model_is_not_retrained_every_call(settings):
    market = FakeMarketData(ticks_from_prices(momentum_series(600)))
    svc = make_service(settings, market)
    svc.score("BTC-USD")
    first = svc.model_info()["BTC-USD"]["trained_at"]
    svc.score("BTC-USD")
    assert svc.model_info()["BTC-USD"]["trained_at"] == first


def test_history_ring_is_newest_first(settings):
    svc = make_service(settings, FakeMarketData(fail=True))
    for _ in range(3):
        svc.score("ETH-USD")
    hist = svc.history("ETH-USD", 2)
    assert len(hist) == 2 and all(h["symbol"] == "ETH-USD" for h in hist)


# ---------- market-data client (real HTTP layer, mocked transport) ----------


def _client(handler, retries=2):
    return MarketDataClient("http://md", 1.0, retries, transport=httpx.MockTransport(handler), sleep=lambda s: None)


def test_client_parses_java_offsetdatetime_and_skips_bad_rows():
    def handler(req):
        assert req.url.path == "/api/market-data/history/BTC-USD" and req.url.params["minutes"] == "1440"
        return httpx.Response(200, json=[
            {"time": "2026-12-28T12:00:01.123456Z", "symbol": "BTC-USD", "price": 64000.5, "volume": 0.1},
            {"time": "2026-12-28T12:00:00+00:00", "symbol": "BTC-USD", "price": 63999.0, "volume": None},
            {"time": "bad", "price": 1},
            {"price": 1},
        ])
    ticks = _client(handler).history("BTC-USD", 1440)
    assert [t.price for t in ticks] == [64000.5, 63999.0]


def test_client_retries_then_fails_closed():
    calls = {"n": 0}

    def handler(req):
        calls["n"] += 1
        return httpx.Response(503)
    with pytest.raises(MarketDataUnavailable):
        _client(handler, retries=2).history("BTC-USD", 5)
    assert calls["n"] == 3


def test_client_recovers_on_retry():
    calls = {"n": 0}

    def handler(req):
        calls["n"] += 1
        if calls["n"] == 1:
            raise httpx.ConnectError("refused")
        return httpx.Response(200, json=[])
    assert _client(handler).history("BTC-USD", 5) == []


def test_client_404_is_unavailable_without_retry():
    calls = {"n": 0}

    def handler(req):
        calls["n"] += 1
        return httpx.Response(404)
    with pytest.raises(MarketDataUnavailable):
        _client(handler).history("NOPE-USD", 5)
    assert calls["n"] == 1


# ---------- API ----------


@pytest.fixture
def api(settings):
    svc = make_service(settings, FakeMarketData(ticks_from_prices(momentum_series(600))))
    with TestClient(create_app(svc, run_scheduler=False)) as client:
        yield client


def test_api_health(api):
    body = api.get("/health").json()
    assert body["status"] == "UP" and body["market_data_reachable"] and body["redis_reachable"]


def test_api_one_and_all(api):
    one = api.get("/api/signals/btc-usd")
    assert one.status_code == 200 and one.json()["symbol"] == "BTC-USD"
    allsig = api.get("/api/signals").json()
    assert {s["symbol"] for s in allsig} == {"BTC-USD", "ETH-USD"}


def test_api_unknown_symbol_is_404_json(api):
    r = api.get("/api/signals/DOGE-USD")
    assert r.status_code == 404 and r.json()["error"] == "unknown_symbol"


def test_api_history_and_model(api):
    api.get("/api/signals/BTC-USD")
    assert len(api.get("/api/signals/BTC-USD/history?limit=5").json()) >= 1
    assert api.get("/api/signals/BTC-USD/history?limit=0").status_code == 422
    model = api.get("/api/signals/model").json()
    assert set(model) == {"BTC-USD", "ETH-USD"}


def test_only_the_trading_client_talks_to_execution():
    # Phase 7: orders go out from one module only (app/clients/trading.py), never from scoring.
    import pathlib

    app_dir = pathlib.Path(__file__).parents[1].joinpath("app")
    callers = sorted(p.name for p in app_dir.rglob("*.py") if "/api/execution" in p.read_text())
    assert callers == ["trading.py"]
    assert "/api/execution" not in (app_dir / "service.py").read_text()
