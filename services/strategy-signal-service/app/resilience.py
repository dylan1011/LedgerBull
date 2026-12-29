"""Phase 9: a small circuit breaker for this service's outbound calls.

CLOSED: calls go through; consecutive failures are counted.
OPEN:   after `failure_threshold` failures in a row, calls fail at once (no waiting on timeouts)
        for `open_seconds`.
HALF_OPEN: then exactly one trial call is let through. Success closes the breaker; failure
        opens it again for another `open_seconds`.

Only "the other side is not answering" should be recorded as a failure. A normal business
answer (404, 400, a reject) is a success: the dependency is up.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable

CLOSED = "CLOSED"
OPEN = "OPEN"
HALF_OPEN = "HALF_OPEN"


class CircuitBreaker:
    def __init__(
        self,
        name: str,
        failure_threshold: int = 5,
        open_seconds: float = 10.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.name = name
        self.failure_threshold = max(1, failure_threshold)
        self.open_seconds = max(0.0, open_seconds)
        self._clock = clock
        self._lock = threading.Lock()
        self._state = CLOSED
        self._failures = 0
        self._opened_at = 0.0
        self._trial_in_flight = False
        self.rejected_calls = 0

    def _refresh(self) -> None:
        if self._state == OPEN and self._clock() - self._opened_at >= self.open_seconds:
            self._state = HALF_OPEN
            self._trial_in_flight = False

    @property
    def state(self) -> str:
        with self._lock:
            self._refresh()
            return self._state

    def allow(self) -> bool:
        with self._lock:
            self._refresh()
            if self._state == CLOSED:
                return True
            if self._state == HALF_OPEN and not self._trial_in_flight:
                self._trial_in_flight = True
                return True
            self.rejected_calls += 1
            return False

    def record_success(self) -> None:
        with self._lock:
            self._state = CLOSED
            self._failures = 0
            self._trial_in_flight = False

    def record_failure(self) -> None:
        with self._lock:
            self._failures += 1
            if self._state == HALF_OPEN or self._failures >= self.failure_threshold:
                self._state = OPEN
                self._opened_at = self._clock()
                self._trial_in_flight = False

    def snapshot(self) -> dict[str, object]:
        with self._lock:
            self._refresh()
            return {
                "state": self._state,
                "consecutive_failures": self._failures,
                "rejected_calls": self.rejected_calls,
            }
