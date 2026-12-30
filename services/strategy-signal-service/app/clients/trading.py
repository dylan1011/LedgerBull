"""HTTP clients the strategy runner uses: position-service (read) and execution-service (orders).

This is the ONLY module in this service that talks to execution-service. Orders always go
through execution's REST API, so every pre-trade check and the kill switch still apply; the
runner never talks to the matching engine directly.
"""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from ..resilience import CircuitBreaker
from ..telemetry import TracingTransport


@dataclass(frozen=True)
class PositionView:
    net_quantity: int
    killed: bool


@dataclass(frozen=True)
class OrderResult:
    result: str  # ACCEPTED | REJECTED | ERROR
    detail: str
    filled_quantity: int = 0


INTERNAL_TOKEN_HEADER = "X-Internal-Token"  # noqa: S105 (header name, not a secret)


def _headers(token: str) -> dict[str, str]:
    return {INTERNAL_TOKEN_HEADER: token} if token else {}


class PositionReader:
    def __init__(
        self,
        base_url: str,
        timeout_seconds: float,
        transport: httpx.BaseTransport | None = None,
        internal_token: str = "",
        breaker: CircuitBreaker | None = None,
    ) -> None:
        self._client = httpx.Client(
            base_url=base_url.rstrip("/"),
            timeout=timeout_seconds,
            transport=TracingTransport(transport),
            headers=_headers(internal_token),
        )
        self.breaker = breaker or CircuitBreaker("position-service")

    def get(self, symbol: str) -> PositionView | None:
        """Net position and kill-state. 404 means never traded (flat). None means unknown: fail closed."""
        if not self.breaker.allow():
            return None  # circuit open: unknown position, the runner skips (fail closed)
        try:
            response = self._client.get(f"/api/positions/{symbol}")
        except httpx.HTTPError:
            self.breaker.record_failure()
            return None
        if response.status_code >= 500:
            self.breaker.record_failure()
            return None
        self.breaker.record_success()
        if response.status_code == 404:
            return PositionView(net_quantity=0, killed=False)
        if response.status_code != 200:
            return None
        try:
            body = response.json()
            return PositionView(
                net_quantity=int(body["net_quantity"]),
                killed=str(body.get("risk_status") or "ACTIVE").upper() == "KILLED",
            )
        except (ValueError, KeyError, TypeError):
            return None


class OrderSender:
    def __init__(
        self,
        base_url: str,
        timeout_seconds: float,
        retries: int = 1,
        transport: httpx.BaseTransport | None = None,
        internal_token: str = "",
        breaker: CircuitBreaker | None = None,
    ) -> None:
        self._client = httpx.Client(
            base_url=base_url.rstrip("/"),
            timeout=timeout_seconds,
            transport=TracingTransport(transport),
            headers=_headers(internal_token),
        )
        self._retries = max(0, retries)
        self.breaker = breaker or CircuitBreaker("execution-service")

    def market_order(self, order_id: str, symbol: str, side: str, quantity: int) -> OrderResult:
        """Sends one MARKET order tagged source=STRATEGY.

        A retry after a timeout reuses the same order_id, so execution's duplicate check makes
        the retry safe: the order can never be placed twice.
        """
        body = {
            "order_id": order_id,
            "symbol": symbol,
            "side": side,
            "type": "MARKET",
            "quantity": quantity,
            "source": "STRATEGY",
        }
        if not self.breaker.allow():
            return OrderResult("ERROR", "execution circuit open (failing fast, no order sent)")
        last = "unknown error"
        for attempt in range(self._retries + 1):
            try:
                response = self._client.post("/api/execution/orders", json=body)
            except httpx.HTTPError as exc:
                last = type(exc).__name__
                continue
            result = self._interpret(response, retried=attempt > 0)
            # 5xx (e.g. 503 engine unavailable, 504 engine timeout) means the order path is down.
            if response.status_code >= 500:
                self.breaker.record_failure()
            else:
                self.breaker.record_success()
            return result
        self.breaker.record_failure()
        return OrderResult("ERROR", f"execution unreachable ({last})")

    @staticmethod
    def _interpret(response: httpx.Response, retried: bool) -> OrderResult:
        try:
            payload = response.json()
        except ValueError:
            payload = {}
        if not isinstance(payload, dict):
            payload = {}
        code = response.status_code
        if code == 200:
            if payload.get("accepted") is False:
                return OrderResult("REJECTED", str(payload.get("reject_reason") or "rejected by matching engine"))
            fills = payload.get("fills") or []
            filled = sum(int(f.get("quantity", 0)) for f in fills if isinstance(f, dict))
            return OrderResult("ACCEPTED", f"filled {filled}", filled)
        if code == 409 and retried:
            # The first try reached execution before the timeout: the order already exists.
            return OrderResult("ACCEPTED", "placed on first try (duplicate id on retry)")
        if code in (400, 409):
            return OrderResult("REJECTED", str(payload.get("error") or f"HTTP {code}"))
        return OrderResult("ERROR", str(payload.get("error") or f"HTTP {code} from execution"))
