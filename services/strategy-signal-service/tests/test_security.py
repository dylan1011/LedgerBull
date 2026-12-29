from __future__ import annotations

import httpx
from fastapi.testclient import TestClient

from app.clients.trading import OrderSender, PositionReader
from app.main import create_app

from .conftest import FakeMarketData, make_service, momentum_series, ticks_from_prices


def _client(monkeypatch, token: str) -> TestClient:
    monkeypatch.setenv("SIGNAL_SYMBOLS", "BTC-USD,ETH-USD")
    monkeypatch.setenv("INTERNAL_SERVICE_TOKEN", token)
    from app.config import Settings

    svc = make_service(Settings(), FakeMarketData(ticks_from_prices(momentum_series(200))))
    return TestClient(create_app(svc, run_scheduler=False))


def test_api_needs_internal_token(monkeypatch):
    with _client(monkeypatch, "s3cret-token") as client:
        assert client.get("/api/signals/BTC-USD").status_code == 401
        assert client.get("/api/signals/BTC-USD", headers={"X-Internal-Token": "wrong"}).status_code == 401
        assert client.get("/api/signals/BTC-USD", headers={"X-Internal-Token": "s3cret-token"}).status_code == 200


def test_health_stays_open(monkeypatch):
    with _client(monkeypatch, "s3cret-token") as client:
        assert client.get("/health").status_code == 200


def test_empty_token_means_check_off(monkeypatch):
    with _client(monkeypatch, "") as client:
        assert client.get("/api/signals/BTC-USD").status_code == 200


def test_trading_clients_send_the_token():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("x-internal-token"))
        if request.method == "GET":
            return httpx.Response(404, json={})
        return httpx.Response(200, json={"accepted": True, "fills": []})

    t = httpx.MockTransport(handler)
    PositionReader("http://pos", 1.0, transport=t, internal_token="tok").get("BTC-USD")
    OrderSender("http://exec", 1.0, transport=t, internal_token="tok").market_order("1", "BTC-USD", "BUY", 1)
    assert seen == ["tok", "tok"]
