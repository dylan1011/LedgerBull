"""HTTP client for market-data-service.

Data ownership rule: this service reads market data only through market-data-service's API,
never its database. Calls have a timeout and bounded retries with backoff; on failure they raise
MarketDataUnavailable so the caller can fail closed.
"""

from __future__ import annotations

import random
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

import httpx

from ..resilience import CircuitBreaker
from ..telemetry import TracingTransport


class MarketDataUnavailable(Exception):
    outage: bool = False  # True only when market-data did not answer (counts for the breaker)

    """Market data could not be read. The caller must not invent a signal."""


@dataclass(frozen=True)
class Tick:
    time: datetime
    price: float


def _parse_time(raw: str) -> datetime:
    # Java OffsetDateTime is ISO-8601, e.g. 2026-12-28T12:00:01.123456Z or +00:00.
    value = raw.replace("Z", "+00:00")
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError(f"tick time has no timezone: {raw!r}")
    return parsed


class MarketDataClient:
    def __init__(
        self,
        base_url: str,
        timeout_seconds: float = 2.0,
        retries: int = 2,
        transport: httpx.BaseTransport | None = None,
        sleep: Callable[[float], None] = time.sleep,
        breaker: CircuitBreaker | None = None,
        rand: Callable[[], float] = random.random,
    ) -> None:
        self._client = httpx.Client(
            base_url=base_url.rstrip("/"), timeout=timeout_seconds, transport=TracingTransport(transport)
        )
        self._retries = max(0, retries)
        self._sleep = sleep
        self._rand = rand
        # Phase 9: fail fast while market-data is down; signals turn UNAVAILABLE at once.
        self.breaker = breaker or CircuitBreaker("market-data")

    def close(self) -> None:
        self._client.close()

    def _get(self, path: str, params: dict[str, object] | None = None) -> object:
        if not self.breaker.allow():
            raise MarketDataUnavailable("market-data circuit open (failing fast)")
        try:
            result = self._get_with_retries(path, params)
        except MarketDataUnavailable as exc:
            if getattr(exc, "outage", False):
                self.breaker.record_failure()
            else:
                self.breaker.record_success()  # it answered; the answer was just not usable
            raise
        self.breaker.record_success()
        return result

    def _backoff(self, attempt: int) -> float:
        # Exponential backoff with jitter (50-100% of the step), so many callers do not retry in step.
        return 0.2 * (2**attempt) * (0.5 + self._rand() / 2)

    def _get_with_retries(self, path: str, params: dict[str, object] | None) -> object:
        last_error: str = "unknown error"
        for attempt in range(self._retries + 1):
            try:
                response = self._client.get(path, params=params)
            except httpx.HTTPError as exc:
                last_error = f"{type(exc).__name__}"
            else:
                if response.status_code == 404:
                    raise MarketDataUnavailable(f"no market data for {path}")
                if 500 <= response.status_code < 600:
                    last_error = f"HTTP {response.status_code}"
                elif response.status_code != 200:
                    raise MarketDataUnavailable(f"HTTP {response.status_code} from market-data")
                else:
                    try:
                        return response.json()
                    except ValueError as exc:
                        raise MarketDataUnavailable("market-data returned invalid JSON") from exc
            if attempt < self._retries:
                self._sleep(self._backoff(attempt))
        exc = MarketDataUnavailable(f"market-data unreachable after {self._retries + 1} tries ({last_error})")
        exc.outage = True
        raise exc

    def history(self, symbol: str, minutes: int) -> list[Tick]:
        payload = self._get(f"/api/market-data/history/{symbol}", params={"minutes": minutes})
        if not isinstance(payload, list):
            raise MarketDataUnavailable("history response is not a list")
        ticks: list[Tick] = []
        for item in payload:
            try:
                price = float(item["price"])
                ts = _parse_time(str(item["time"]))
            except (KeyError, TypeError, ValueError):
                continue  # skip one bad row, never the whole series
            if price > 0:
                ticks.append(Tick(time=ts, price=price))
        return ticks

    def reachable(self, symbol: str) -> bool:
        try:
            self._get(f"/api/market-data/latest/{symbol}")
            return True
        except MarketDataUnavailable:
            return False
