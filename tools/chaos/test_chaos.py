"""Unit tests for the chaos tool, with a fake Toxiproxy and fake databases (no Docker needed).

    python3 -m unittest discover -s tools/chaos
"""
import http.server
import json
import threading
import time
import unittest

import chaos


class FakeToxiproxy(http.server.BaseHTTPRequestHandler):
    proxies: dict = {}
    resting: list = []      # fake execution: resting test orders
    cancelled: list = []

    def log_message(self, *args):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/proxies":
            return self._send(200, self.proxies)
        if self.path.startswith("/api/execution/book/BTC-USD"):
            return self._send(200, {"bids": [{"price": 100.5, "quantity": 3}], "asks": []})
        if self.path.startswith("/api/execution/book/"):
            return self._send(200, {"bids": [], "asks": []})
        if self.path.startswith("/api/execution/orders?symbol=BTC-USD&status=NEW"):
            return self._send(200, {"content": [{"order_id": o, "type": "LIMIT"} for o in self.resting]})
        if self.path.startswith("/api/execution/orders?"):
            return self._send(200, {"content": []})
        return self._send(404, {})

    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(n) or b"{}")
        parts = self.path.strip("/").split("/")
        if self.path == "/reset":
            for p in self.proxies.values():
                p.update(enabled=True, toxics=[])
            return self._send(200, {})
        if len(parts) == 3 and parts[2] == "toxics":
            self.proxies[parts[1]]["toxics"].append(body)
            return self._send(200, body)
        if self.path.startswith("/api/execution/orders/") and self.path.endswith("/cancel"):
            oid = parts[3]
            if oid in self.resting:
                self.resting.remove(oid)
                self.cancelled.append(oid)
            return self._send(200, {})
        if len(parts) == 2:
            self.proxies[parts[1]].update(body)
            return self._send(200, self.proxies[parts[1]])
        return self._send(404, {})

    def do_DELETE(self):
        parts = self.path.strip("/").split("/")
        p = self.proxies[parts[1]]
        p["toxics"] = [t for t in p["toxics"] if t["name"] != parts[3]]
        self.send_response(204)
        self.end_headers()


class ChaosToolTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        names = ["engine", "execution_db", "position_db", "redis", "execution_api", "position_api"]
        FakeToxiproxy.proxies = {n: {"name": n, "listen": "0.0.0.0:1", "upstream": "x:1", "enabled": True, "toxics": []} for n in names}
        cls.srv = http.server.HTTPServer(("127.0.0.1", 0), FakeToxiproxy)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{cls.srv.server_port}"
        chaos.TOXI = url
        chaos.EXEC = url

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def test_every_fault_targets_a_real_proxy_and_has_a_fast_limit(self):
        proxies = {p["name"] for p in json.load(open(chaos.ROOT / "chaos" / "toxiproxy.json"))}
        for f in chaos.FAULTS.values():
            self.assertIn(f.proxy, proxies, f.name)
            self.assertTrue(f.cut or f.toxics, f.name)
            self.assertLessEqual(f.limit_ms, 5000, f"{f.name}: a probe must never wait longer than 5 s")
            self.assertTrue(f.allowed and 500 not in f.allowed, f"{f.name}: a 500 is never a correct answer")

    def test_toxics_are_added_and_removed(self):
        t, f = chaos.Toxi(), chaos.FAULTS["execution_api_slow"]
        t.apply(f)
        self.assertEqual([x["type"] for x in FakeToxiproxy.proxies["execution_api"]["toxics"]], ["latency", "bandwidth"])
        t.remove(f)
        self.assertEqual(FakeToxiproxy.proxies["execution_api"]["toxics"], [])

    def test_cut_disables_and_restores_the_link(self):
        t, f = chaos.Toxi(), chaos.FAULTS["engine_cut"]
        t.apply(f)
        self.assertFalse(FakeToxiproxy.proxies["engine"]["enabled"])
        t.remove(f)
        self.assertTrue(FakeToxiproxy.proxies["engine"]["enabled"])

    def test_safety_checks_find_lost_and_mismatched_records(self):
        def q_exec(sql):
            if "group by side, price" in sql:
                return [["BUY", "10050", "3"]] if "BTC-USD" in sql else []
            if "select id from fills" in sql:
                return [["1"], ["2"]]
            return []

        def q_pos(sql):
            if "execution_fill_id from" in sql:
                return [["1"]]
            if "net_quantity from positions" in sql:
                return [["BTC-USD", "5"]]
            if "sum(case" in sql:
                return [["BTC-USD", "4"]]
            return []

        old = chaos.q_exec, chaos.q_pos
        chaos.q_exec, chaos.q_pos = q_exec, q_pos
        try:
            r = chaos.run_invariants()
        finally:
            chaos.q_exec, chaos.q_pos = old
        self.assertEqual(r["I4"], ["trade record 2 not in position-service"])
        self.assertEqual(r["I5"], ["BTC-USD: net_quantity 5 but trade records give 4"])
        self.assertEqual(r["I6"], [], "book level 100.50 x 3 matches the database")
        self.assertEqual(r["I1"] + r["I2"] + r["I3"], [])

    def test_probe_token_is_cached_privately(self):
        import os
        import tempfile
        from pathlib import Path
        g = chaos.Gateway.__new__(chaos.Gateway)
        with tempfile.TemporaryDirectory() as d:
            g.TOKEN_FILE = Path(d) / ".probe-token"
            fd = os.open(g.TOKEN_FILE, os.O_WRONLY | os.O_CREAT, 0o600)
            os.write(fd, b"cached-jwt")
            os.close(fd)
            g.login()  # must reuse the file, not call the gateway
            self.assertEqual(g.token, "cached-jwt")
            self.assertEqual(oct(g.TOKEN_FILE.stat().st_mode & 0o777), "0o600")

    def test_cleanup_cancels_every_resting_test_order(self):
        FakeToxiproxy.resting = ["11", "12", "13"]
        FakeToxiproxy.cancelled = []
        self.assertEqual(chaos.cancel_resting_orders(), 3)
        self.assertEqual(sorted(FakeToxiproxy.cancelled), ["11", "12", "13"])
        self.assertEqual(FakeToxiproxy.resting, [])

    def test_report_names_the_seed_and_every_fault(self):
        ev = chaos.Event("engine_cut", time.time(), time.time() + 20, 503, 12.0, "PASS", 3.2)
        empty = {c: [] for c, _, _ in chaos.INVARIANTS}
        md = chaos.render_report({"run": "r1", "seed": 7, "minutes": 3, "rate": 4, "safe": False, "result": "PASS", "settle": "ok",
                                  "events": [ev.__dict__], "k6": {}, "alerts": [], "orders": {},
                                  "invariants_new": empty, "invariants_preexisting": empty})
        self.assertIn("--seed 7", md)
        self.assertIn("`engine_cut`", md)
        self.assertIn("3.2 s", md)


if __name__ == "__main__":
    unittest.main()
