"""Shared cache: the latest signal per symbol at Redis key signal:latest:{symbol} with a TTL.

Same pattern as latest:price:{symbol}. If Redis is down the service keeps serving from memory
and logs a warning; it never crashes because of the cache.
"""

from __future__ import annotations

import json
import logging
from typing import Protocol

log = logging.getLogger("strategy-signal-service.cache")


class _RedisLike(Protocol):
    def setex(self, name: str, time: int, value: str) -> object: ...
    def ping(self) -> object: ...


def key_for(symbol: str) -> str:
    return f"signal:latest:{symbol}"


class SignalCache:
    def __init__(self, client: _RedisLike | None, ttl_seconds: int) -> None:
        self._client = client
        self._ttl = ttl_seconds

    def put(self, symbol: str, payload: dict[str, object]) -> bool:
        if self._client is None:
            return False
        try:
            self._client.setex(key_for(symbol), self._ttl, json.dumps(payload, separators=(",", ":")))
            return True
        except Exception as exc:  # redis-py raises many types; the cache must never break scoring
            log.warning("redis write failed for %s: %s", symbol, type(exc).__name__)
            return False

    def healthy(self) -> bool:
        if self._client is None:
            return False
        try:
            self._client.ping()
            return True
        except Exception:
            return False


def redis_client(host: str, port: int) -> _RedisLike:
    import redis

    return redis.Redis(host=host, port=port, socket_timeout=0.5, socket_connect_timeout=0.5)
