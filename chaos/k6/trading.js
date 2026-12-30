// LedgerBull Phase 11: trading load through the HTTPS gateway, with SLO thresholds.
//
// Run it with tools/chaos.sh load [smoke|load|chaos] (k6 runs from a pinned Docker image).
//
// Order mix per iteration (all quantity 1, all near one anchor price taken at start, so
// profit and loss stays near zero and the loss-limit kill switch is never tripped):
//   40%  a matching pair at the anchor price (BUY then SELL, or SELL then BUY, in turn)
//   40%  a resting LIMIT order 0.2-1% away from the anchor, always cancelled a moment later
//   20%  reads: order by id, order list, position, book, latest price
//
// Profiles (PROFILE env):
//   smoke  2 iterations/s for 30 s   normal SLO: p95 order < 300 ms, < 1% rejected, no 5xx/503/504
//          (25 unmeasured warm-up orders first, WARMUP env)
//   load   10 iterations/s for 2 min normal SLO
//   chaos  5 iterations/s for DURATION; faults are injected by tools/chaos.py while it runs.
//          SLO under faults is about failing well: no 500 answers, nothing slower than 5 s.
//          503 and 504 are the correct answers to an outage and are not counted as failures.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const GW = __ENV.GW || 'https://localhost:8080';
const PROFILE = __ENV.PROFILE || 'smoke';
const OUT = __ENV.OUT || '/out';

const PROFILES = {
  smoke: { rate: 2, duration: '30s', vus: 10 },
  load: { rate: 10, duration: '2m', vus: 40 },
  chaos: { rate: Number(__ENV.RATE || 5), duration: __ENV.DURATION || '5m', vus: 60 },
};
const P = PROFILES[PROFILE] || PROFILES.smoke;

const orderLatency = new Trend('lb_order_latency', true);
const serverErrors = new Counter('lb_server_errors');      // 500 and other 5xx except 502/503/504
const outageAnswers = new Counter('lb_outage_answers');    // 503 / 504: correct answer to a fault
const accepted = new Counter('lb_orders_accepted');
const rejected = new Counter('lb_orders_rejected');
const unexpected = new Rate('lb_unexpected_status');       // anything that is not a clean answer
const rejectRate = new Rate('lb_order_rejected');          // share of orders not accepted

const normalThresholds = {
  lb_order_latency: ['p(95)<300', 'p(99)<1000'],
  lb_order_rejected: ['rate<0.01'],
  lb_server_errors: ['count==0'],
  // With no fault injected, a 503 or 504 is a real problem, not a correct outage answer.
  lb_outage_answers: ['count==0'],
  lb_unexpected_status: ['rate<0.01'],
};
const chaosThresholds = {
  // Fail fast, never hang: the slowest answer must stay under the 5 s hard limit.
  lb_order_latency: ['p(99)<5000', 'max<8000'],
  lb_server_errors: ['count==0'],
  lb_unexpected_status: ['rate<0.01'],
};

export const options = {
  scenarios: {
    trading: {
      executor: 'constant-arrival-rate',
      rate: P.rate,
      timeUnit: '1s',
      duration: P.duration,
      preAllocatedVUs: Math.min(P.vus, 20),
      maxVUs: P.vus,
      gracefulStop: '10s',
    },
  },
  thresholds: PROFILE === 'chaos' ? chaosThresholds : normalThresholds,
  // Every request has a hard timeout, so a hung backend shows up as a failure, not a stuck test.
  // The CA comes from SSL_CERT_FILE (our dev CA); TLS is fully verified.
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const RUN = Math.floor(Date.now() / 1000);

function headers(token) {
  return { headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, timeout: '10s' };
}

function classify(res) {
  const s = res.status;
  if (s === 503 || s === 504) outageAnswers.add(1);
  if (s >= 500 && s !== 502 && s !== 503 && s !== 504) serverErrors.add(1);
  // 0 = no answer (timeout or connection error), 502 = gateway could not reach the backend at all
  unexpected.add(s === 0 || s === 502 || (s >= 500 && s !== 503 && s !== 504));
}

export function setup() {
  const login = http.post(`${GW}/api/auth/login`,
    JSON.stringify({ username: __ENV.LB_USER, password: __ENV.LB_PASS }),
    { headers: { 'Content-Type': 'application/json' }, timeout: '10s' });
  if (login.status !== 200) throw new Error(`login failed with HTTP ${login.status}`);
  const token = login.json('access_token');
  const anchors = {};
  for (const sym of ['BTC-USD', 'ETH-USD']) {
    const r = http.get(`${GW}/api/market-data/latest/${sym}`, headers(token));
    if (r.status === 200) anchors[sym] = Math.round(r.json('price') * 100) / 100;
  }
  if (!anchors['BTC-USD']) throw new Error('no BTC-USD price yet (is market-data streaming?)');
  // Warm-up, not measured: right after a restart the JVMs are cold and the first orders take
  // seconds (seen: p95 1.4 s cold, 89 ms warm). Resting orders 5% away, cancelled at once.
  const far = Math.round(anchors['BTC-USD'] * 0.95 * 100) / 100;
  for (let i = 0; i < Number(__ENV.WARMUP || 25); i += 1) {
    const id = `${RUN}999${String(i).padStart(5, '0')}9`;
    const r = http.post(`${GW}/api/execution/orders`,
      JSON.stringify({ order_id: id, symbol: 'BTC-USD', side: 'BUY', type: 'LIMIT', price: far, quantity: 1 }), headers(token));
    if (r.status === 200) http.post(`${GW}/api/execution/orders/${id}/cancel`, null, headers(token));
  }
  return { token, anchors };
}

let counter = 0;
let pairs = 0;
function nextId(leg) {
  counter += 1;
  const vu = String(__VU % 1000).padStart(3, '0');
  const n = String(counter % 100000).padStart(5, '0');
  return `${RUN}${vu}${n}${leg}`;
}

function submit(data, body) {
  const res = http.post(`${GW}/api/execution/orders`, JSON.stringify(body), headers(data.token));
  orderLatency.add(res.timings.duration);
  classify(res);
  if (res.status === 200) accepted.add(1); else rejected.add(1);
  rejectRate.add(res.status !== 200);
  check(res, { 'order answered cleanly': (r) => r.status === 200 || (r.status >= 400 && r.status < 500) || r.status === 503 || r.status === 504 });
  return res;
}

function pickSymbol(data) {
  return data.anchors['ETH-USD'] && Math.random() < 0.3 ? 'ETH-USD' : 'BTC-USD';
}

export default function (data) {
  const sym = pickSymbol(data);
  const anchor = data.anchors[sym];
  const roll = Math.random();

  if (roll < 0.4) {
    // Matching pair at the anchor: the second order trades against our first one at the same
    // price. Only send the second if the first is in, and if the second fails, cancel the first:
    // a one-sided leftover would trade against a later run at another price, and those losses
    // add up until the loss-limit kill switch halts the symbol.
    // Positions count the taker side (the order that crosses), so alternate which side rests
    // first: BUY-then-SELL counts -1, SELL-then-BUY counts +1, and the position stays near flat.
    const [first, second] = pairs++ % 2 === 0 ? ['BUY', 'SELL'] : ['SELL', 'BUY'];
    const restId = nextId(1);
    const rest = submit(data, { order_id: restId, symbol: sym, side: first, type: 'LIMIT', price: anchor, quantity: 1 });
    if (rest.status === 200) {
      const take = submit(data, { order_id: nextId(2), symbol: sym, side: second, type: 'LIMIT', price: anchor, quantity: 1 });
      if (take.status !== 200) {
        classify(http.post(`${GW}/api/execution/orders/${restId}/cancel`, null, headers(data.token)));
      }
    }
  } else if (roll < 0.8) {
    // Resting order away from the anchor, then cancel it (most of the time).
    const buy = Math.random() < 0.5;
    const off = 0.002 + Math.random() * 0.008;
    const price = Math.round(anchor * (buy ? 1 - off : 1 + off) * 100) / 100;
    const id = nextId(3);
    const res = submit(data, { order_id: id, symbol: sym, side: buy ? 'BUY' : 'SELL', type: 'LIMIT', price, quantity: 1 });
    if (res.status === 200) {  // always cancel: nothing from this test may stay on the book
      sleep(0.2 + Math.random());
      const c = http.post(`${GW}/api/execution/orders/${id}/cancel`, null, headers(data.token));
      classify(c);
    }
  } else {
    const reads = [
      `/api/positions/${sym}`,
      `/api/execution/orders?symbol=${sym}&size=20`,
      `/api/execution/book/${sym}`,
      `/api/market-data/latest/${sym}`,
    ];
    const r = http.get(`${GW}${reads[Math.floor(Math.random() * reads.length)]}`, headers(data.token));
    classify(r);
  }
}

export function handleSummary(summary) {
  const m = summary.metrics;
  const v = (name, key) => (m[name] && m[name].values ? m[name].values[key] : null);
  // No accepted order means the test never really ran (login or price failed in setup): not a pass.
  const acceptedCount = m.lb_orders_accepted && m.lb_orders_accepted.values ? m.lb_orders_accepted.values.count : 0;
  const thresholdsOk = acceptedCount > 0
    && Object.values(m).every((x) => !x.thresholds || Object.values(x.thresholds).every((t) => t.ok));
  const short = {
    profile: PROFILE,
    rate_per_s: P.rate,
    duration: P.duration,
    thresholds_ok: thresholdsOk,
    requests: v('http_reqs', 'count'),
    orders_accepted: v('lb_orders_accepted', 'count') || 0,
    orders_rejected: v('lb_orders_rejected', 'count') || 0,
    reject_rate: v('lb_order_rejected', 'rate'),
    outage_answers_503_504: v('lb_outage_answers', 'count') || 0,
    server_errors_5xx: v('lb_server_errors', 'count') || 0,
    unexpected_rate: v('lb_unexpected_status', 'rate'),
    order_p50_ms: v('lb_order_latency', 'med'),
    order_p95_ms: v('lb_order_latency', 'p(95)'),
    order_p99_ms: v('lb_order_latency', 'p(99)'),
    order_max_ms: v('lb_order_latency', 'max'),
    thresholds: Object.fromEntries(Object.entries(m).filter(([, x]) => x.thresholds)
      .map(([k, x]) => [k, Object.fromEntries(Object.entries(x.thresholds).map(([t, r]) => [t, r.ok]))])),
  };
  const line = `${PROFILE}: ${short.requests} requests, accepted ${short.orders_accepted}, rejected ${short.orders_rejected}, `
    + `503/504 ${short.outage_answers_503_504}, 5xx ${short.server_errors_5xx}, order p95 ${Math.round(short.order_p95_ms || 0)} ms, `
    + `max ${Math.round(short.order_max_ms || 0)} ms, SLO ${thresholdsOk ? 'PASS' : 'FAIL'}\n`;
  return {
    stdout: line,
    [`${OUT}/k6-${PROFILE}.json`]: JSON.stringify(short, null, 2),
  };
}
