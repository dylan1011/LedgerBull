#!/usr/bin/env python3
"""LedgerBull Phase 11 chaos tool. Run it through tools/chaos.sh (that loads the dev secrets).

    tools/chaos.sh status                      proxies and active faults
    tools/chaos.sh faults                      list the fault catalog
    tools/chaos.sh fault NAME [--seconds N]    inject one fault (until `clear`, or for N seconds)
    tools/chaos.sh clear                       remove every fault
    tools/chaos.sh cleanup                     cancel leftover resting test orders (dev stack)
    tools/chaos.sh probe                       one probe order through the gateway (status, ms)
    tools/chaos.sh load [smoke|load|chaos]     k6 load test with SLO thresholds
    tools/chaos.sh check                       safety checks (invariants) on the databases + engine
    tools/chaos.sh run [--minutes 5] [--seed 42] [--rate 5] [--safe]
                                               random chaos run: faults while k6 trades, then
                                               safety checks and a report in logs/chaos/<run>/

Only the Python standard library is used. Faults go through Toxiproxy (chaos/docker-compose.yml);
`tools/stack.sh chaos on` must be active so the apps connect through it.
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import random
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
TOXI = os.environ.get("TOXIPROXY_URL", "http://127.0.0.1:8474")
GW = os.environ.get("GW", "https://localhost:8080")
EXEC = os.environ.get("EXECUTION_URL", "http://localhost:8082")
PROM = os.environ.get("PROM", "http://localhost:9090")
GRAF = os.environ.get("GRAF", "http://localhost:3001")
CA = str(ROOT / "certs" / "ca.crt")
SYMBOLS = ("BTC-USD", "ETH-USD")
K6_IMAGE = "grafana/k6:1.8.0"

# ---------------------------------------------------------------- fault catalog
# allowed: HTTP answers that are correct for a probe order while the fault is active.
# limit_ms: the probe must be answered within this time (fail fast, never hang).


@dataclass(frozen=True)
class Fault:
    name: str
    proxy: str
    toxics: tuple = ()          # (type, attributes) pairs; empty + cut=True means link down
    cut: bool = False
    hard: bool = False          # can hit the order path mid-flight (outcome unknown)
    allowed: tuple = (200,)
    limit_ms: int = 3000
    what: str = ""


FAULTS = {f.name: f for f in [
    Fault("engine_slow", "engine", (("latency", {"latency": 300, "jitter": 100}),),
          allowed=(200,), limit_ms=2500, what="engine answers 300 ms late"),
    Fault("engine_jitter", "engine", (("latency", {"latency": 50, "jitter": 400}),),
          allowed=(200,), limit_ms=2500, what="engine answers with 0-450 ms random delay"),
    Fault("engine_fragmented", "engine", (("slicer", {"average_size": 64, "size_variation": 32, "delay": 200}),),
          allowed=(200,), limit_ms=2500, what="gRPC frames split into small TCP pieces"),
    Fault("engine_timeout", "engine", (("latency", {"latency": 2600}),), hard=True,
          allowed=(503, 504), limit_ms=3500, what="engine slower than the 2 s deadline: 504, order UNKNOWN, then settled"),
    Fault("engine_cut", "engine", cut=True,
          allowed=(503,), limit_ms=1500, what="engine unreachable: fail fast, breaker opens"),
    Fault("position_slow", "position_api", (("latency", {"latency": 400}),),
          allowed=(200,), limit_ms=2500, what="pre-trade position check 400 ms late"),
    Fault("position_timeout", "position_api", (("latency", {"latency": 2500}),),
          allowed=(400, 503), limit_ms=3500, what="position check slower than its 2 s timeout: fail closed"),
    Fault("position_cut", "position_api", cut=True,
          allowed=(400, 503), limit_ms=1500, what="position-service unreachable: fail closed"),
    Fault("execution_api_slow", "execution_api", (("latency", {"latency": 800}), ("bandwidth", {"rate": 32})),
          allowed=(200,), limit_ms=2500, what="position-service polling of trade records slow and narrow"),
    Fault("execution_api_cut", "execution_api", cut=True,
          allowed=(200,), limit_ms=2500, what="position-service cannot poll trade records; orders still work"),
    Fault("execution_db_slow", "execution_db", (("latency", {"latency": 150, "jitter": 100}),),
          allowed=(200,), limit_ms=3000, what="execution database 100-250 ms slow"),
    Fault("execution_db_cut", "execution_db", cut=True, hard=True,
          allowed=(503,), limit_ms=5000, what="execution database unreachable: 503, nothing half-saved"),
    Fault("execution_db_reset", "execution_db", (("reset_peer", {"timeout": 500}),), hard=True,
          allowed=(200, 503), limit_ms=5000, what="execution database connections reset mid-query"),
    Fault("position_db_slow", "position_db", (("latency", {"latency": 200}),),
          allowed=(200,), limit_ms=3000, what="position database 200 ms slow"),
    Fault("position_db_cut", "position_db", cut=True,
          allowed=(400, 503), limit_ms=3500, what="position database unreachable: orders fail closed"),
    Fault("redis_slow", "redis", (("latency", {"latency": 200}),),
          allowed=(200,), limit_ms=2500, what="Redis 200 ms slow (under the 500 ms timeout)"),
    Fault("redis_timeout", "redis", (("latency", {"latency": 900}),),
          allowed=(200, 400, 503), limit_ms=3000, what="Redis slower than its 500 ms timeout: no price, fail closed"),
    Fault("redis_cut", "redis", cut=True,
          allowed=(200, 400, 503), limit_ms=2500, what="Redis down: rate limit fails open, risk fails closed"),
]}

# ---------------------------------------------------------------- small HTTP helpers


def http(method: str, url: str, body=None, headers=None, timeout=10.0, ctx=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(url, data=data, method=method, headers={"Content-Type": "application/json", **(headers or {})})
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as r:
            raw = r.read()
            status = r.status
    except urllib.error.HTTPError as e:
        raw, status = e.read(), e.code
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError):
        return 0, None, (time.monotonic() - t0) * 1000
    ms = (time.monotonic() - t0) * 1000
    try:
        return status, json.loads(raw) if raw else None, ms
    except ValueError:
        return status, raw.decode(errors="replace"), ms


def tls():
    return ssl.create_default_context(cafile=CA)


# ---------------------------------------------------------------- Toxiproxy


class Toxi:
    def proxies(self) -> dict:
        s, body, _ = http("GET", f"{TOXI}/proxies", timeout=3)
        if s != 200:
            raise SystemExit("Toxiproxy is not reachable on :8474. Run: tools/stack.sh chaos on")
        return body

    def reset(self):
        http("POST", f"{TOXI}/reset", timeout=5)

    def apply(self, f: Fault):
        if f.cut:
            http("POST", f"{TOXI}/proxies/{f.proxy}", {"enabled": False}, timeout=5)
            return
        for i, (kind, attrs) in enumerate(f.toxics):
            s, body, _ = http("POST", f"{TOXI}/proxies/{f.proxy}/toxics",
                              {"name": f"{f.name}_{i}", "type": kind, "stream": "downstream", "toxicity": 1.0, "attributes": attrs},
                              timeout=5)
            if s != 200:
                raise RuntimeError(f"toxiproxy refused {f.name}: HTTP {s} {body}")

    def remove(self, f: Fault):
        if f.cut:
            http("POST", f"{TOXI}/proxies/{f.proxy}", {"enabled": True}, timeout=5)
            return
        for i in range(len(f.toxics)):
            http("DELETE", f"{TOXI}/proxies/{f.proxy}/toxics/{f.name}_{i}", timeout=5)


# ---------------------------------------------------------------- databases (docker exec psql)


def psql(container: str, db: str, sql: str) -> list[list[str]]:
    out = subprocess.run(
        ["docker", "exec", container, "psql", "-U", "ledgerbull", "-d", db, "-tA", "-F", "\t", "-v", "ON_ERROR_STOP=1", "-c", sql],
        capture_output=True, text=True, timeout=60)
    if out.returncode != 0:
        raise RuntimeError(f"psql on {container} failed: {out.stderr.strip()[:200]}")
    return [line.split("\t") for line in out.stdout.splitlines() if line.strip()]


def q_exec(sql):
    return psql("ledgerbull-postgres", "ledgerbull_execution", sql)


def q_pos(sql):
    return psql("ledgerbull-position-postgres", "ledgerbull_position", sql)


# ---------------------------------------------------------------- safety checks (invariants)
# Each check returns a set of string keys, one per violation. A chaos run compares the sets
# before and after, so a problem left over from older tests is reported but does not fail the run.


def inv_fill_totals() -> set[str]:
    """I1: an order's filled quantity equals the sum of its trade records (as taker and maker)."""
    rows = q_exec("""
        with f as (
          select order_id, sum(q) q from (
            select taker_order_id order_id, fill_quantity q from fills
            union all select maker_order_id, fill_quantity from fills) x group by order_id)
        select o.order_id, o.status, o.filled_quantity, coalesce(f.q, 0)
        from orders o left join f on f.order_id = o.order_id
        where o.filled_quantity <> coalesce(f.q, 0)""")
    return {f"order {r[0]} ({r[1]}): filled_quantity {r[2]} but trade records sum to {r[3]}" for r in rows}


def inv_order_state() -> set[str]:
    """I2: quantities add up and the status matches them."""
    rows = q_exec("""
        select order_id, status, original_quantity, filled_quantity, remaining_quantity from orders
        where filled_quantity > original_quantity
           or remaining_quantity <> original_quantity - filled_quantity
           or (status = 'FILLED' and remaining_quantity <> 0)
           or (status in ('NEW', 'REJECTED') and filled_quantity <> 0)""")
    return {f"order {r[0]} ({r[1]}): original {r[2]}, filled {r[3]}, remaining {r[4]}" for r in rows}


def inv_unknown() -> set[str]:
    """I3: no order is left UNKNOWN once the engine is reachable again."""
    return {f"order {r[0]} still UNKNOWN since {r[1]}" for r in q_exec(
        "select order_id, created_at from orders where status = 'UNKNOWN'")}


def inv_ingest() -> set[str]:
    """I4: every trade record reached position-service exactly once (the unique index stops doubles)."""
    ex = {r[0] for r in q_exec("select id from fills")}
    po = {r[0] for r in q_pos("select execution_fill_id from processed_fills where execution_fill_id is not null")}
    missing = sorted(ex - po, key=int)
    phantom = sorted(po - ex, key=int)
    return {f"trade record {i} not in position-service" for i in missing} | {f"position-service has trade record {i} that execution does not" for i in phantom}


def inv_positions() -> set[str]:
    """I5: each net position equals what its processed trade records add up to."""
    have = {r[0]: int(r[1]) for r in q_pos("select symbol, net_quantity from positions")}
    want = {r[0]: int(r[1]) for r in q_pos("""
        select symbol, sum(case when upper(taker_side) = 'BUY' then fill_quantity else -fill_quantity end)
        from processed_fills where upper(taker_side) in ('BUY', 'SELL') group by symbol""")}
    out = set()
    for sym in set(have) | set(want):
        if have.get(sym, 0) != want.get(sym, 0):
            out.add(f"{sym}: net_quantity {have.get(sym, 0)} but trade records give {want.get(sym, 0)}")
    return out


def inv_book() -> set[str]:
    """I6: what the database says is resting equals what the engine's book holds, level by level."""
    token = os.environ.get("INTERNAL_SERVICE_TOKEN", "")
    out = set()
    for sym in SYMBOLS:
        s, book, _ = http("GET", f"{EXEC}/api/execution/book/{sym}", headers={"X-Internal-Token": token}, timeout=5)
        if s != 200 or not isinstance(book, dict):
            out.add(f"{sym}: engine book not readable (HTTP {s})")
            continue
        engine = {}
        for side, key in (("BUY", "bids"), ("SELL", "asks")):
            for lvl in book.get(key) or []:
                engine[(side, round(float(lvl["price"]) * 100))] = int(lvl["quantity"])
        db = {(r[0], int(r[1])): int(r[2]) for r in q_exec(f"""
            select side, price, sum(remaining_quantity) from orders
            where symbol = '{sym}' and order_type = 'LIMIT' and status in ('NEW', 'PARTIALLY_FILLED')
              and remaining_quantity > 0 group by side, price""")}
        for key in set(engine) | set(db):
            if engine.get(key, 0) != db.get(key, 0):
                out.add(f"{sym} {key[0]} @ {key[1] / 100:.2f}: engine has {engine.get(key, 0)}, database says {db.get(key, 0)}")
    return out


INVARIANTS = [
    ("I1", "order totals match trade records", inv_fill_totals),
    ("I2", "order quantities and status agree", inv_order_state),
    ("I3", "no order left UNKNOWN", inv_unknown),
    ("I4", "every trade record reached positions once", inv_ingest),
    ("I5", "positions match trade records", inv_positions),
    ("I6", "database resting orders match the engine book", inv_book),
]


def run_invariants() -> dict[str, list[str]]:
    res = {}
    for code, _, fn in INVARIANTS:
        try:
            res[code] = sorted(fn())
        except Exception as e:  # noqa: BLE001 - a check that cannot run is itself a finding
            res[code] = [f"check could not run: {e}"]
    return res


def settle(max_s: int = 120) -> str:
    """Wait until the system is quiet: no UNKNOWN orders, positions caught up with trade records."""
    t0 = time.time()
    while time.time() - t0 < max_s:
        try:
            unknown = int(q_exec("select count(*) from orders where status = 'UNKNOWN'")[0][0])
            ex_max = int(q_exec("select coalesce(max(id), 0) from fills")[0][0])
            po_max = int(q_pos("select coalesce(max(execution_fill_id), 0) from processed_fills")[0][0])
        except Exception:  # noqa: BLE001
            time.sleep(3)
            continue
        if unknown == 0 and po_max >= ex_max:
            return f"settled in {int(time.time() - t0)} s"
        time.sleep(3)
    return f"not settled after {max_s} s (UNKNOWN orders or position-service behind)"


# ---------------------------------------------------------------- test hygiene
# Test traffic must not pile up between runs. Leftover resting orders from one run trade against
# the next run at a different price, and the losses add up until the loss-limit kill switch halts
# BTC-USD (seen: -51,955 USD realized after a day of test runs, then every order rejected).


def internal_headers() -> dict:
    return {"X-Internal-Token": os.environ.get("INTERNAL_SERVICE_TOKEN", "")}


def cancel_resting_orders() -> int:
    """Cancel every resting order on the test symbols (dev stack only). Returns how many."""
    cancelled = 0
    for sym in SYMBOLS:
        for status in ("NEW", "PARTIALLY_FILLED"):
            for _ in range(50):  # pages of up to 200; cancelled orders drop out of the list
                s, page, _ = http("GET", f"{EXEC}/api/execution/orders?symbol={sym}&status={status}&size=200",
                                  headers=internal_headers(), timeout=10)
                rows = (page or {}).get("content", []) if s == 200 and isinstance(page, dict) else []
                rows = [r for r in rows if r.get("type") == "LIMIT"]
                if not rows:
                    break
                before = cancelled
                for r in rows:
                    cs, _, _ = http("POST", f"{EXEC}/api/execution/orders/{r['order_id']}/cancel", headers=internal_headers(), timeout=10)
                    cancelled += cs == 200
                if cancelled == before:
                    break
    return cancelled


def halted_symbols() -> list[str]:
    out = []
    for sym in SYMBOLS:
        s, body, _ = http("GET", f"http://localhost:8083/api/positions/{sym}", headers=internal_headers(), timeout=5)
        if s == 200 and isinstance(body, dict) and str(body.get("risk_status", "")).upper() == "KILLED":
            out.append(f"{sym} ({body.get('risk_reason', '')})")
    return out


def need_trading_allowed():
    halted = halted_symbols()
    if halted:
        raise SystemExit("kill switch is ON for " + ", ".join(halted) + ". Test runs cannot place orders. "
                         "Reset the dev test data first: tools/stack.sh reset-data --yes")


# ---------------------------------------------------------------- probe orders through the gateway


class Gateway:
    def __init__(self):
        self.ctx = tls()
        self.token = ""

    # Every `tools/chaos.sh probe` is a new process. Logging in each time hit the gateway's login
    # rate limit (10 per minute) during the drills, so the token is kept for 30 minutes in a file
    # only this user can read (logs/ is gitignored). The JWT lives 60 minutes.
    TOKEN_FILE = ROOT / "logs" / "chaos" / ".probe-token"
    TOKEN_MAX_AGE_S = 30 * 60

    def login(self, fresh: bool = False):
        f = self.TOKEN_FILE
        if not fresh and f.exists() and time.time() - f.stat().st_mtime < self.TOKEN_MAX_AGE_S:
            self.token = f.read_text().strip()
            if self.token:
                return
        creds = {"username": os.environ.get("LEDGERBULL_ADMIN_USERNAME", "admin"),
                 "password": os.environ.get("LEDGERBULL_ADMIN_PASSWORD", "")}
        s, body, _ = http("POST", f"{GW}/api/auth/login", creds, ctx=self.ctx)
        if s == 429:  # login limit hit anyway: wait for the window to roll over, once
            time.sleep(15)
            s, body, _ = http("POST", f"{GW}/api/auth/login", creds, ctx=self.ctx)
        if s != 200:
            raise SystemExit(f"gateway login failed (HTTP {s}); is the stack up?")
        self.token = body["access_token"]
        f.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(f, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w") as out:
            out.write(self.token)

    def call(self, method, path, body=None, timeout=10.0):
        status, data, ms = http(method, f"{GW}{path}", body, {"Authorization": f"Bearer {self.token}"}, timeout, self.ctx)
        if status == 401:  # cached token expired or the gateway restarted with a new key
            self.login(fresh=True)
            status, data, ms = http(method, f"{GW}{path}", body, {"Authorization": f"Bearer {self.token}"}, timeout, self.ctx)
        return status, data, ms

    def probe(self) -> tuple[int, float]:
        """A resting BUY 5% under the market, cancelled straight away: it never trades."""
        s, latest, _ = http("GET", "http://localhost:8081/api/market-data/latest/BTC-USD", timeout=3)
        price = round(float(latest["price"]) * 0.95, 2) if s == 200 and isinstance(latest, dict) else 1.0
        oid = f"{int(time.time() * 1000)}{random.randint(100, 999)}"
        status, _, ms = self.call("POST", "/api/execution/orders",
                                  {"order_id": oid, "symbol": "BTC-USD", "side": "BUY", "type": "LIMIT", "price": price, "quantity": 1})
        if status == 200:
            self.call("POST", f"/api/execution/orders/{oid}/cancel")
        return status, ms


# ---------------------------------------------------------------- Grafana + Prometheus


def annotate(start_s: float, end_s: float, text: str, tags: list[str]):
    pw = os.environ.get("GRAFANA_ADMIN_PASSWORD", "")
    if not pw:
        return
    auth = base64.b64encode(f"admin:{pw}".encode()).decode()
    http("POST", f"{GRAF}/api/annotations",
         {"time": int(start_s * 1000), "timeEnd": int(end_s * 1000), "tags": ["chaos", *tags], "text": text},
         {"Authorization": f"Basic {auth}"}, timeout=5)


def alerts_fired(start_s: float, end_s: float) -> list[str]:
    q = urllib.parse.urlencode({"query": 'ALERTS{alertstate="firing"}', "start": int(start_s), "end": int(end_s), "step": "15"})
    s, body, _ = http("GET", f"{PROM}/api/v1/query_range?{q}", timeout=10)
    if s != 200 or not isinstance(body, dict):
        return ["(Prometheus not reachable)"]
    names = set()
    for series in body.get("data", {}).get("result", []):
        lab = series.get("metric", {})
        names.add(f"{lab.get('alertname')}{' (' + lab['job'] + ')' if lab.get('job') else ''}")
    return sorted(names)


def order_counts(start_s: float, end_s: float) -> dict[str, float]:
    window = max(60, int(end_s - start_s))
    q = urllib.parse.urlencode({"query": f"sum by (result, reason) (increase(ledgerbull_orders_total[{window}s]))", "time": int(end_s)})
    s, body, _ = http("GET", f"{PROM}/api/v1/query?{q}", timeout=10)
    out = {}
    if s == 200 and isinstance(body, dict):
        for r in body.get("data", {}).get("result", []):
            lab = r["metric"]
            out[f"{lab.get('result')}/{lab.get('reason', '')}"] = round(float(r["value"][1]))
    return out


# ---------------------------------------------------------------- k6


def k6_cmd(profile: str, out_dir: Path, duration: str = "", rate: int = 5) -> list[str]:
    out_dir.mkdir(parents=True, exist_ok=True)
    env = ["-e", f"PROFILE={profile}", "-e", "GW=https://localhost:8080", "-e", "OUT=/out",
           "-e", "SSL_CERT_FILE=/certs/ca.crt", "-e", f"RATE={rate}",
           "-e", f"LB_USER={os.environ.get('LEDGERBULL_ADMIN_USERNAME', 'admin')}",
           "-e", "LB_PASS"]  # value taken from this process's environment, never on the command line
    if duration:
        env += ["-e", f"DURATION={duration}"]
    # Run as the current user, so the summary k6 writes into out_dir belongs to us.
    return ["docker", "run", "--rm", "--network", "host", "--user", f"{os.getuid()}:{os.getgid()}", *env,
            "-v", f"{ROOT / 'chaos' / 'k6'}:/scripts:ro", "-v", f"{CA}:/certs/ca.crt:ro", "-v", f"{out_dir}:/out",
            K6_IMAGE, "run", "--quiet", "/scripts/trading.js"]


def k6_env() -> dict:
    return {**os.environ, "LB_PASS": os.environ.get("LEDGERBULL_ADMIN_PASSWORD", "")}


# ---------------------------------------------------------------- commands


def cmd_status(_):
    for name, p in sorted(Toxi().proxies().items()):
        toxics = ", ".join(f"{t['type']}{t['attributes']}" for t in p.get("toxics", [])) or "-"
        print(f"  {name:14} {'up  ' if p['enabled'] else 'CUT '} {p['listen']:>14} -> {p['upstream']:<28} faults: {toxics}")
    mode = (ROOT / "logs" / "chaos.mode").exists()
    print(f"  apps wired through Toxiproxy: {'yes' if mode else 'NO (run tools/stack.sh chaos on)'}")


def cmd_faults(_):
    for f in FAULTS.values():
        print(f"  {f.name:20} {'hard ' if f.hard else '     '}{f.what}  [probe expects {'/'.join(map(str, f.allowed))} in < {f.limit_ms} ms]")


def cmd_fault(a):
    f = FAULTS.get(a.name)
    if not f:
        raise SystemExit(f"unknown fault {a.name}; see: tools/chaos.sh faults")
    t = Toxi()
    t.proxies()
    t.apply(f)
    print(f"fault on: {f.name} ({f.what})")
    if a.seconds:
        start = time.time()
        time.sleep(a.seconds)
        t.remove(f)
        annotate(start, time.time(), f.name, [f.name])
        print(f"fault off: {f.name}")


def cmd_guard(_):
    need_trading_allowed()
    print("trading allowed: no kill switch on for " + ", ".join(SYMBOLS))


def cmd_cleanup(_):
    print(f"cancelled {cancel_resting_orders()} resting test order(s) on {', '.join(SYMBOLS)}")


def cmd_clear(_):
    Toxi().reset()
    print("all faults removed, all links up")


def cmd_probe(_):
    g = Gateway()
    g.login()
    s, ms = g.probe()
    print(json.dumps({"status": s, "ms": round(ms)}))


def need_chaos_mode():
    if not (ROOT / "logs" / "chaos.mode").exists():
        raise SystemExit("run tools/stack.sh chaos on first (it wires the apps through Toxiproxy and raises the "
                         "per-user order rate limit for the load test)")


def cmd_load(a):
    need_chaos_mode()
    need_trading_allowed()
    out = ROOT / "logs" / "chaos" / f"load-{time.strftime('%Y%m%d-%H%M%S')}"
    r = subprocess.run(k6_cmd(a.profile, out), env=k6_env())
    print(f"summary: {out / f'k6-{a.profile}.json'}")
    print(f"cleanup: cancelled {cancel_resting_orders()} leftover resting order(s)")
    sys.exit(r.returncode)


def cmd_check(a):
    """Run the safety checks. --save FILE keeps the result; --since FILE fails only on new problems."""
    if a.settle:
        print("  " + settle(a.settle))
    res = run_invariants()
    if a.save:
        Path(a.save).write_text(json.dumps(res))
    base = json.loads(Path(a.since).read_text()) if a.since else {}
    bad = 0
    for code, name, _ in INVARIANTS:
        items = [x for x in res[code] if x not in set(base.get(code, []))]
        old = len(res[code]) - len(items)
        bad += len(items)
        note = f"  ({old} from before, ignored)" if old else ""
        print(f"  {code} {name:48} {'PASS' if not items else 'FAIL'}  {len(items)} problem(s){note}")
        for line in items[:5]:
            print(f"       - {line}")
    sys.exit(1 if bad else 0)


@dataclass
class Event:
    fault: str
    start: float
    end: float = 0.0
    probe_status: int = -1
    probe_ms: float = 0.0
    verdict: str = ""
    recovered_s: float = -1.0   # seconds from fault removed to the first accepted probe order
    notes: list = field(default_factory=list)


def cmd_run(a):
    rng = random.Random(a.seed)
    run_id = time.strftime("%Y%m%d-%H%M%S") + f"-seed{a.seed}"
    out = ROOT / "logs" / "chaos" / run_id
    out.mkdir(parents=True, exist_ok=True)
    pool = [f for f in FAULTS.values() if not (a.safe and f.hard)]
    toxi = Toxi()
    toxi.proxies()
    toxi.reset()
    need_chaos_mode()
    need_trading_allowed()
    gw = Gateway()
    gw.login()

    print(f"chaos run {run_id}: {a.minutes} min, {len(pool)} fault types, k6 at {a.rate} iterations/s")
    print("  settling and taking the baseline safety checks...")
    print("  " + settle(60))
    before = run_invariants()

    t_start = time.time()
    total_s = int(a.minutes * 60)
    k6 = subprocess.Popen(k6_cmd("chaos", out, f"{total_s}s", a.rate), env=k6_env(),
                          stdout=open(out / "k6.log", "w"), stderr=subprocess.STDOUT)
    time.sleep(min(20, total_s // 6))  # traffic first, so every fault hits a running system

    events: list[Event] = []
    while time.time() - t_start < total_s - 40:
        f = rng.choice(pool)
        hold = rng.randint(20, 45)
        ev = Event(f.name, time.time())
        toxi.apply(f)
        print(f"  {time.strftime('%H:%M:%S')}  fault on   {f.name:20} for {hold} s  ({f.what})")
        time.sleep(min(6, hold / 3))  # let breakers and timeouts react before the probe
        ev.probe_status, ev.probe_ms = gw.probe()
        ok = ev.probe_status in f.allowed and ev.probe_ms < f.limit_ms
        ev.verdict = "PASS" if ok else "FAIL"
        print(f"             probe -> HTTP {ev.probe_status} in {ev.probe_ms:.0f} ms (expects {'/'.join(map(str, f.allowed))} < {f.limit_ms} ms) {ev.verdict}")
        time.sleep(max(0, hold - (time.time() - ev.start)))
        toxi.remove(f)
        ev.end = time.time()
        # Self-healing: after the fault, orders must be accepted again without anyone touching
        # anything (breakers half-open and close, pools reconnect). Next fault only once healthy.
        while time.time() - ev.end < 90:
            s, _ = gw.probe()
            if s == 200:
                ev.recovered_s = round(time.time() - ev.end, 1)
                break
            time.sleep(2)
        if ev.recovered_s < 0:
            ev.verdict = "FAIL"
            ev.notes.append("did not recover within 90 s")
        print(f"             fault off; {'recovered in ' + str(ev.recovered_s) + ' s' if ev.recovered_s >= 0 else 'NOT recovered in 90 s'}")
        annotate(ev.start, ev.end, f"{f.name}: {f.what} (probe HTTP {ev.probe_status}, {ev.probe_ms:.0f} ms)", [f.name])
        events.append(ev)
        time.sleep(rng.randint(5, 12))  # quiet time between faults

    toxi.reset()
    print("  faults done; waiting for k6 to finish...")
    k6.wait()
    print(f"  cleanup: cancelled {cancel_resting_orders()} leftover resting order(s)")
    t_end = time.time()
    print("  " + (msg := settle(120)))
    after = run_invariants()

    new = {c: sorted(set(after[c]) - set(before[c])) for c in after}
    old = {c: sorted(set(after[c]) & set(before[c])) for c in after}
    k6_sum = {}
    if (out / "k6-chaos.json").exists():
        k6_sum = json.loads((out / "k6-chaos.json").read_text())
    fired = alerts_fired(t_start, t_end + 60)
    counts = order_counts(t_start, t_end)

    ok_inv = not any(new.values())
    ok_probe = all(e.verdict == "PASS" for e in events)
    ok_k6 = bool(k6_sum.get("thresholds_ok"))
    result = "PASS" if ok_inv and ok_probe and ok_k6 else "FAIL"

    data = {"run": run_id, "seed": a.seed, "minutes": a.minutes, "rate": a.rate, "safe": a.safe, "result": result,
            "settle": msg, "events": [e.__dict__ for e in events], "k6": k6_sum, "alerts": fired, "orders": counts,
            "invariants_new": new, "invariants_preexisting": old}
    (out / "result.json").write_text(json.dumps(data, indent=2))
    (out / "report.md").write_text(render_report(data))
    print(f"\nRESULT {result}: safety checks {'PASS' if ok_inv else 'FAIL'}, probes {'PASS' if ok_probe else 'FAIL'}, "
          f"k6 SLO {'PASS' if ok_k6 else 'FAIL'}")
    print(f"report: {out / 'report.md'}")
    sys.exit(0 if result == "PASS" else 1)


def render_report(d: dict) -> str:
    def t(s):
        return time.strftime("%H:%M:%S", time.localtime(s))
    lines = [f"# Chaos run {d['run']}", "",
             f"**Result: {d['result']}** · seed {d['seed']} · {d['minutes']} min · k6 {d['rate']} iterations/s"
             f"{' · safe faults only' if d['safe'] else ''}", "",
             f"Run it again with the same faults in the same order: `tools/chaos.sh run --minutes {d['minutes']} --seed {d['seed']} --rate {d['rate']}{' --safe' if d['safe'] else ''}`",
             "", "## Faults", "", "| Start | End | Fault | What it does | Probe during the fault | Recovered after | Verdict |", "|---|---|---|---|---|---|---|"]
    for e in d["events"]:
        f = FAULTS[e["fault"]]
        rec = f"{e['recovered_s']} s" if e["recovered_s"] >= 0 else "not in 90 s"
        lines.append(f"| {t(e['start'])} | {t(e['end'])} | `{e['fault']}` | {f.what} | HTTP {e['probe_status']} in {e['probe_ms']:.0f} ms "
                     f"(expects {'/'.join(map(str, f.allowed))} < {f.limit_ms} ms) | {rec} | {e['verdict']} |")
    k = d["k6"] or {}
    lines += ["", "## Load (k6, while the faults ran)", ""]
    if k:
        lines += [f"- SLO: **{'PASS' if k.get('thresholds_ok') else 'FAIL'}** (no 500s, p99 < 5 s, max < 8 s, < 1% unexpected answers)",
                  f"- requests {k.get('requests')}, orders accepted {k.get('orders_accepted')}, rejected {k.get('orders_rejected')}",
                  f"- 503/504 answers (correct during an outage): {k.get('outage_answers_503_504')}; other 5xx: {k.get('server_errors_5xx')}",
                  f"- order latency p50 {k.get('order_p50_ms') or 0:.0f} ms, p95 {k.get('order_p95_ms') or 0:.0f} ms, p99 {k.get('order_p99_ms') or 0:.0f} ms, max {k.get('order_max_ms') or 0:.0f} ms"]
        for metric, ths in (k.get("thresholds") or {}).items():
            for th, ok in ths.items():
                lines.append(f"  - `{metric}` {th}: {'ok' if ok else 'FAILED'}")
    else:
        lines.append("- no k6 summary (see k6.log in this folder)")
    lines += ["", "## Orders by result (Prometheus)", ""]
    lines += [f"- {k_}: {v}" for k_, v in sorted(d["orders"].items())] or ["- (no data)"]
    lines += ["", "## Alerts that fired", ""] + ([f"- {x}" for x in d["alerts"]] or ["- none"])
    lines += ["", "## Safety checks after the run", "", f"Settle: {d['settle']}", "", "| Check | New problems | Problems from before the run |", "|---|---|---|"]
    for code, name, _ in INVARIANTS:
        lines.append(f"| {code} {name} | {len(d['invariants_new'][code])} | {len(d['invariants_preexisting'][code])} |")
    for code, name, _ in INVARIANTS:
        if d["invariants_new"][code]:
            lines += ["", f"### {code} {name}: new problems", ""] + [f"- {x}" for x in d["invariants_new"][code][:30]]
    lines += ["", "Grafana: the faults are marked as orange annotations (tag `chaos`) on the LedgerBull overview dashboard.", ""]
    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(prog="tools/chaos.sh", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("status").set_defaults(fn=cmd_status)
    sub.add_parser("faults").set_defaults(fn=cmd_faults)
    p = sub.add_parser("fault")
    p.add_argument("name")
    p.add_argument("--seconds", type=int, default=0)
    p.set_defaults(fn=cmd_fault)
    sub.add_parser("clear").set_defaults(fn=cmd_clear)
    sub.add_parser("cleanup").set_defaults(fn=cmd_cleanup)
    sub.add_parser("guard").set_defaults(fn=cmd_guard)
    sub.add_parser("probe").set_defaults(fn=cmd_probe)
    p = sub.add_parser("load")
    p.add_argument("profile", nargs="?", default="smoke", choices=["smoke", "load", "chaos"])
    p.set_defaults(fn=cmd_load)
    p = sub.add_parser("check")
    p.add_argument("--save", help="write the result to this file (a baseline)")
    p.add_argument("--since", help="only problems not already in this baseline file count")
    p.add_argument("--settle", type=int, default=0, help="first wait up to N s for the system to go quiet")
    p.set_defaults(fn=cmd_check)
    p = sub.add_parser("run")
    p.add_argument("--minutes", type=float, default=5)
    p.add_argument("--seed", type=int, default=int(time.time()) % 100000)
    p.add_argument("--rate", type=int, default=5)
    p.add_argument("--safe", action="store_true", help="skip faults that can hit an order mid-flight")
    p.set_defaults(fn=cmd_run)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()
