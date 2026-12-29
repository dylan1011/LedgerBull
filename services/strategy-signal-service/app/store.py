"""Durable history: every signal and every strategy decision, in one SQLite file.

Signals were in memory only in Phase 6 and were lost on restart. This file keeps them, plus
the runner's decisions (HOLD / SKIP / ORDER / DRY_RUN with the reason), so you can always see
why the strategy did or did not trade. One writer (this service); reads are cheap.
"""

from __future__ import annotations

import json
import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path

_SCHEMA = """
CREATE TABLE IF NOT EXISTS signals (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol       TEXT NOT NULL,
    generated_at TEXT NOT NULL,
    status       TEXT NOT NULL,
    signal       TEXT,
    payload      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_signals_symbol_id ON signals (symbol, id);

CREATE TABLE IF NOT EXISTS decisions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at   TEXT NOT NULL,
    symbol       TEXT NOT NULL,
    decision     TEXT NOT NULL,
    side         TEXT,
    quantity     INTEGER,
    reason       TEXT,
    signal       TEXT,
    prob_up      REAL,
    confidence   REAL,
    model_used   TEXT,
    net_before   INTEGER,
    order_id     TEXT,
    order_result TEXT,
    order_detail TEXT,
    filled_qty   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_decisions_symbol_id ON decisions (symbol, id);
"""

DECISION_FIELDS = (
    "created_at",
    "symbol",
    "decision",
    "side",
    "quantity",
    "reason",
    "signal",
    "prob_up",
    "confidence",
    "model_used",
    "net_before",
    "order_id",
    "order_result",
    "order_detail",
    "filled_qty",
)


# Fixed text, no user input: one placeholder per DECISION_FIELDS entry, same order.
_INSERT_DECISION = (
    "INSERT INTO decisions (created_at, symbol, decision, side, quantity, reason, signal, prob_up, "
    "confidence, model_used, net_before, order_id, order_result, order_detail, filled_qty) "
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
)


def _iso(ts: datetime) -> str:
    return ts.isoformat().replace("+00:00", "Z")


class HistoryStore:
    def __init__(self, path: str, retention_days: int = 30) -> None:
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._lock = threading.Lock()
        self._retention = timedelta(days=retention_days)
        self._writes = 0
        with self._lock:
            if path != ":memory:":
                self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.executescript(_SCHEMA)
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    # ---------- signals ----------

    def add_signal(self, result: dict[str, object]) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO signals (symbol, generated_at, status, signal, payload) VALUES (?, ?, ?, ?, ?)",
                (
                    result["symbol"],
                    result["generated_at"],
                    result["status"],
                    result.get("signal"),
                    json.dumps(result, separators=(",", ":")),
                ),
            )
            self._conn.commit()
        self._maybe_prune()

    def signals(self, symbol: str, limit: int) -> list[dict[str, object]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT payload FROM signals WHERE symbol = ? ORDER BY id DESC LIMIT ?", (symbol, limit)
            ).fetchall()
        return [json.loads(r["payload"]) for r in rows]

    # ---------- decisions ----------

    def add_decision(self, decision: dict[str, object]) -> dict[str, object]:
        values = tuple(decision.get(f) for f in DECISION_FIELDS)
        with self._lock:
            cur = self._conn.execute(_INSERT_DECISION, values)
            self._conn.commit()
            new_id = cur.lastrowid
        self._maybe_prune()
        return {"id": new_id, **{f: decision.get(f) for f in DECISION_FIELDS}}

    def decisions(self, symbol: str | None, limit: int) -> list[dict[str, object]]:
        sql = "SELECT * FROM decisions"
        args: tuple[object, ...] = ()
        if symbol:
            sql += " WHERE symbol = ?"
            args = (symbol,)
        sql += " ORDER BY id DESC LIMIT ?"
        with self._lock:
            rows = self._conn.execute(sql, (*args, limit)).fetchall()
        return [dict(r) for r in rows]

    def order_times_since(self, symbol: str, since: datetime) -> list[str]:
        """created_at of real order attempts (not dry runs) for a symbol since a time, newest first."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT created_at FROM decisions WHERE symbol = ? AND decision = 'ORDER' AND created_at >= ? "
                "ORDER BY id DESC",
                (symbol, _iso(since)),
            ).fetchall()
        return [r["created_at"] for r in rows]

    def last_order_time(self, symbol: str) -> str | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT created_at FROM decisions WHERE symbol = ? AND decision = 'ORDER' ORDER BY id DESC LIMIT 1",
                (symbol,),
            ).fetchone()
        return None if row is None else row["created_at"]

    # ---------- housekeeping ----------

    def prune(self, now: datetime) -> None:
        cutoff = _iso(now - self._retention)
        with self._lock:
            self._conn.execute("DELETE FROM signals WHERE generated_at < ?", (cutoff,))
            self._conn.execute("DELETE FROM decisions WHERE created_at < ?", (cutoff,))
            self._conn.commit()

    def _maybe_prune(self) -> None:
        self._writes += 1
        if self._writes % 500 == 0:
            self.prune(datetime.now(UTC))
