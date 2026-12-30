/* Simulated market and account engine for the LedgerBull trading screen.
   - A mock ticker socket streams a price for every asset each 1.5 s.
   - Price history is built once from a seeded random walk that ends at the
     live price, so every range (1D to ALL) joins up with the live ticks.
   - Orders go through the same pre-trade checks as the real platform:
     rate limit, fresh price, position service, kill switch, size, value,
     fat-finger, buying power, matching engine. Each service sits behind a
     circuit breaker (3 failures open it for 10 s, then one trial call).
   - Positions are FIFO lots. Realized loss past the limit trips the kill
     switch for that symbol until it is reset.
   The engine is a plain class with subscribe/getSnapshot, so React reads it
   with useSyncExternalStore. */

import { round2, round8, fmtUsd, fmtQty } from "./format";
import type {
  Asset,
  BookLevel,
  Candle,
  CheckResult,
  Circuit,
  Frequency,
  Lot,
  MarketState,
  Order,
  OrderBook,
  OrderDraft,
  PlaceResult,
  Position,
  PricePoint,
  Quote,
  Range,
  RecurringPlan,
  RiskEvent,
  ServiceId,
  Signal,
  StrategySettings,
  Symbol,
  SymbolRisk,
  Toast,
  Transaction,
} from "./types";

export const TICK_MS = 1500;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MAX_POINTS = 320;
export const TAKER_FEE = 0.006;
export const MAKER_FEE = 0.004;
export const CONVERT_FEE = 0.005;
const SLIPPAGE = 0.0005;
const CIRCUIT_FAILS = 3;
const CIRCUIT_OPEN_MS = 10_000;
const TOAST_MS = 5_000;

interface AssetDef {
  symbol: Symbol;
  name: string;
  color: string;
  price: number;
  supply: number;
  tick: number;
  /** Daily volatility used by the random walk. */
  vol: number;
  /** Typical 24h volume in dollars. */
  volume: number;
}

export const ASSET_DEFS: AssetDef[] = [
  { symbol: "BTC", name: "Bitcoin", color: "#E8930C", price: 94_250, supply: 19_790_000, tick: 0.01, vol: 0.028, volume: 31e9 },
  { symbol: "ETH", name: "Ether", color: "#5B6CD9", price: 3_380, supply: 120_450_000, tick: 0.01, vol: 0.036, volume: 17e9 },
  { symbol: "SOL", name: "Solana", color: "#8E44D9", price: 192.4, supply: 478_000_000, tick: 0.01, vol: 0.048, volume: 4.1e9 },
  { symbol: "XRP", name: "XRP", color: "#3A4250", price: 2.184, supply: 57_300_000_000, tick: 0.0001, vol: 0.05, volume: 6.3e9 },
  { symbol: "ADA", name: "Cardano", color: "#2A5ADA", price: 0.9215, supply: 35_100_000_000, tick: 0.0001, vol: 0.052, volume: 1.2e9 },
  { symbol: "AVAX", name: "Avalanche", color: "#D8413A", price: 38.42, supply: 411_000_000, tick: 0.01, vol: 0.055, volume: 0.8e9 },
  { symbol: "LINK", name: "Chainlink", color: "#2F5FD0", price: 22.61, supply: 638_000_000, tick: 0.01, vol: 0.05, volume: 0.9e9 },
  { symbol: "DOGE", name: "Dogecoin", color: "#B8962E", price: 0.3184, supply: 147_400_000_000, tick: 0.0001, vol: 0.06, volume: 2.6e9 },
  { symbol: "DOT", name: "Polkadot", color: "#D6337A", price: 7.052, supply: 1_530_000_000, tick: 0.001, vol: 0.052, volume: 0.4e9 },
  { symbol: "LTC", name: "Litecoin", color: "#5D7BA8", price: 104.3, supply: 75_400_000, tick: 0.01, vol: 0.042, volume: 0.7e9 },
];

export const SYMBOLS: Symbol[] = ASSET_DEFS.map((d) => d.symbol);
const DEF: Record<Symbol, AssetDef> = Object.fromEntries(ASSET_DEFS.map((d) => [d.symbol, d])) as Record<Symbol, AssetDef>;

/* ---------- small helpers ---------- */

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function gauss(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function seedOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const roundTo = (v: number, tick: number) => {
  const r = Math.round(v / tick) * tick;
  return tick >= 0.01 ? round2(r) : Math.round(r * 1e6) / 1e6;
};

let idCounter = 0;
export function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36).toUpperCase()}${idCounter.toString(36).toUpperCase()}`;
}

/** Index of the last point with t <= time. -1 if none. */
function lastAtOrBefore(points: PricePoint[], time: number): number {
  let lo = 0;
  let hi = points.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= time) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

function downsample(points: PricePoint[], max: number): PricePoint[] {
  if (points.length <= max) return points;
  const step = points.length / max;
  const out: PricePoint[] = [];
  for (let i = 0; i < max - 1; i++) out.push(points[Math.floor(i * step)]);
  out.push(points[points.length - 1]);
  return out;
}

export function rangeStart(range: Range, now: number): number {
  switch (range) {
    case "1D":
      return now - DAY;
    case "1W":
      return now - 7 * DAY;
    case "1M":
      return now - 30 * DAY;
    case "3M":
      return now - 90 * DAY;
    case "YTD":
      return new Date(new Date(now).getFullYear(), 0, 1).getTime();
    case "1Y":
      return now - 365 * DAY;
    case "ALL":
      return now - 5 * 365 * DAY;
  }
}

const FREQ_MS: Record<Frequency, number> = { DAILY: DAY, WEEKLY: 7 * DAY, MONTHLY: 30 * DAY };

/* ---------- mock WebSocket ticker ---------- */

export interface TickerMessage {
  type: "ticker";
  symbol: Symbol;
  price: number;
  ts: number;
}

/** Behaves like a WebSocket feed: start(), stop(), and onmessage per tick. */
export class MockTickerSocket {
  onmessage: ((msg: TickerMessage) => void) | null = null;
  onheartbeat: ((ts: number) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private prices: Record<Symbol, number>;
  private rand = Math.random;

  constructor(start: Record<Symbol, number>) {
    this.prices = { ...start };
  }

  setPrice(symbol: Symbol, price: number) {
    this.prices[symbol] = price;
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.emit(), TICK_MS);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private emit() {
    const ts = Date.now();
    for (const s of SYMBOLS) {
      const d = DEF[s];
      const perTick = (d.vol / Math.sqrt(DAY / TICK_MS)) * 3;
      const next = roundTo(this.prices[s] * Math.exp(perTick * gauss(this.rand)), d.tick);
      this.prices[s] = Math.max(d.tick, next);
      this.onmessage?.({ type: "ticker", symbol: s, price: this.prices[s], ts });
    }
    this.onheartbeat?.(ts);
  }
}

/* ---------- engine ---------- */

interface History {
  /** Daily, hourly and 5-minute points before the session started, oldest first. */
  past: PricePoint[];
  /** Ticks since the session started. */
  live: PricePoint[];
}

function emptyRecord<T>(make: (s: Symbol) => T): Record<Symbol, T> {
  return Object.fromEntries(SYMBOLS.map((s) => [s, make(s)])) as Record<Symbol, T>;
}

function buildHistory(def: AssetDef, endPrice: number, t0: number): PricePoint[] {
  const rand = mulberry32(seedOf(def.symbol + ":history"));
  const backward = (count: number, stepMs: number, fromT: number, fromP: number, vol: number): PricePoint[] => {
    const pts: PricePoint[] = new Array(count);
    let p = fromP;
    for (let i = count - 1; i >= 0; i--) {
      pts[i] = { t: fromT - (count - 1 - i) * stepMs, p: roundTo(p, def.tick) };
      // slight upward drift going forward, so walking back drifts down
      p = Math.max(def.tick * 10, p / Math.exp(vol * gauss(rand) + vol * 0.04));
    }
    return pts;
  };
  const m5 = backward(7 * 288, 5 * MIN, t0, endPrice, def.vol / Math.sqrt(288));
  const h1 = backward(83 * 24, HOUR, m5[0].t - HOUR, m5[0].p, def.vol / Math.sqrt(24));
  const d1 = backward(5 * 365 - 90, DAY, h1[0].t - DAY, h1[0].p, def.vol);
  return [...d1, ...h1, ...m5];
}

export type AccountData = Pick<MarketState, "accountId" | "cash" | "positions" | "orders" | "transactions" | "recurring" | "watchlist" | "risk" | "riskEvents" | "limits" | "strategy">;

export interface EquityPoint {
  t: number;
  equity: number;
}

export class MarketEngine {
  private state!: MarketState;
  private history!: Record<Symbol, History>;
  private books: Partial<Record<Symbol, OrderBook>> = {};
  private listeners = new Set<() => void>();
  private socket: MockTickerSocket | null = null;
  private orderTimes: number[] = [];
  private lastPriceAt = 0;
  private sparkCounter = 0;
  private notifyPrefs = { fills: true, risk: true };
  private signalTick = 0;

  constructor() {
    this.reset(false);
  }

  /* ----- store API for useSyncExternalStore ----- */

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    if (this.listeners.size === 1) this.startFeed();
    return () => {
      this.listeners.delete(fn);
      if (this.listeners.size === 0) this.stopFeed();
    };
  };

  getSnapshot = (): MarketState => this.state;

  private emit(patch: Partial<MarketState>) {
    this.state = { ...this.state, ...patch, version: this.state.version + 1 };
    this.listeners.forEach((fn) => fn());
  }

  private startFeed() {
    const prices = emptyRecord((s) => this.asset(s).price);
    this.socket = new MockTickerSocket(prices);
    const pending: TickerMessage[] = [];
    this.socket.onmessage = (m) => pending.push(m);
    this.socket.onheartbeat = (ts) => {
      this.onTicks(pending.splice(0), ts);
    };
    this.socket.start();
  }

  private stopFeed() {
    this.socket?.stop();
    this.socket = null;
  }

  /* ----- setup ----- */

  reset(notify = true) {
    const t0 = Date.now();
    this.history = emptyRecord((s) => ({ past: buildHistory(DEF[s], DEF[s].price, t0), live: [] }));
    const assets: Asset[] = ASSET_DEFS.map((d) => {
      const past = this.history[d.symbol].past;
      const dayPts = past.filter((p) => p.t >= t0 - DAY);
      const open = past[Math.max(0, lastAtOrBefore(past, t0 - DAY))].p;
      return {
        symbol: d.symbol,
        name: d.name,
        color: d.color,
        price: d.price,
        prevPrice: d.price,
        open24h: open,
        high24h: Math.max(...dayPts.map((p) => p.p)),
        low24h: Math.min(...dayPts.map((p) => p.p)),
        volume24h: d.volume,
        circulatingSupply: d.supply,
        tick: d.tick,
        spark: [],
      };
    });
    const circuits: Circuit[] = [
      { service: "engine", label: "Matching engine", up: true, state: "CLOSED", failures: 0, openUntil: 0 },
      { service: "position", label: "Position service", up: true, state: "CLOSED", failures: 0, openUntil: 0 },
      { service: "marketData", label: "Market data feed", up: true, state: "CLOSED", failures: 0, openUntil: 0 },
    ];
    this.state = {
      now: t0,
      version: 0,
      assets,
      cash: 0,
      positions: emptyRecord<Position>((s) => ({ symbol: s, lots: [], realizedPnl: 0 })),
      orders: [],
      transactions: [],
      recurring: [],
      watchlist: ["BTC", "ETH", "SOL", "LINK", "DOGE"],
      risk: emptyRecord<SymbolRisk>(() => ({ status: "ACTIVE" })),
      riskEvents: [],
      limits: { maxLossPerSymbol: 2_500, maxOrderUsd: 50_000, fatFingerPct: 0.05, ordersPerWindow: 8, windowMs: 10_000 },
      circuits,
      toasts: [],
      signals: {} as Record<Symbol, Signal>,
      strategy: defaultStrategy(),
      usMarketOpen: isUsMarketOpen(t0),
      accountId: this.state?.accountId ?? "LB-" + (100000 + (seedOf(String(t0)) % 900000)),
    };
    this.lastPriceAt = t0;
    this.books = {};
    this.orderTimes = [];
    this.seedAccount(t0);
    this.state = { ...this.state, assets: this.state.assets.map((a) => ({ ...a, spark: this.sparkFor(a.symbol, t0) })) };
    this.state = { ...this.state, signals: this.computeSignals(t0) };
    if (this.socket) {
      this.stopFeed();
      if (this.listeners.size) this.startFeed();
    }
    if (notify) {
      this.toast("info", "Demo reset", "Fresh prices, $125,000 deposited and sample history.");
      this.emit({});
    }
  }

  /* ----- accounts: the market keeps running while users log in and out ----- */

  exportAccount(): AccountData {
    const s = this.state;
    return {
      accountId: s.accountId,
      cash: s.cash,
      positions: s.positions,
      orders: s.orders.slice(0, 500),
      transactions: s.transactions.slice(0, 1000),
      recurring: s.recurring,
      watchlist: s.watchlist,
      risk: s.risk,
      riskEvents: s.riskEvents,
      limits: s.limits,
      strategy: { ...s.strategy, log: s.strategy.log.slice(0, 40) },
    };
  }

  /** Swap in one user's account. With no saved data, start with a sample portfolio or plain demo cash. */
  loadAccount(data: AccountData | null, opts: { accountId: string; sample: boolean }) {
    const now = Date.now();
    this.orderTimes = [];
    this.books = {};
    this.state = {
      ...this.state,
      accountId: opts.accountId,
      cash: 0,
      positions: emptyRecord<Position>((s) => ({ symbol: s, lots: [], realizedPnl: 0 })),
      orders: [],
      transactions: [],
      recurring: [],
      watchlist: ["BTC", "ETH", "SOL", "LINK", "DOGE"],
      risk: emptyRecord<SymbolRisk>(() => ({ status: "ACTIVE" })),
      riskEvents: [],
      limits: { maxLossPerSymbol: 2_500, maxOrderUsd: 50_000, fatFingerPct: 0.05, ordersPerWindow: 8, windowMs: 10_000 },
      toasts: [],
      strategy: defaultStrategy(),
    };
    if (data) {
      this.state = {
        ...this.state,
        ...data,
        accountId: opts.accountId,
        positions: { ...this.state.positions, ...data.positions },
        risk: { ...this.state.risk, ...data.risk },
        limits: { ...this.state.limits, ...data.limits },
        // The runner always starts off after a login, so nothing trades by surprise.
        strategy: { ...defaultStrategy(), ...(data.strategy ?? {}), on: false },
      };
    } else if (opts.sample) {
      this.seedAccount(now);
    } else {
      this.deposit(100_000, now, "Demo cash to start");
    }
    this.emit({});
  }

  setNotifyPrefs(p: { fills: boolean; risk: boolean }) {
    this.notifyPrefs = { ...p };
  }

  private fillToast(title: string, body?: string) {
    if (this.notifyPrefs.fills) this.toast("success", title, body);
  }

  /** Pre-populated, realistic account: deposits, fills over months, open orders, recurring buys. */
  private seedAccount(t0: number) {
    const fills: Array<[number, Symbol, "BUY" | "SELL", number]> = [
      [190, "BTC", "BUY", 0.35],
      [150, "ETH", "BUY", 4.2],
      [110, "SOL", "BUY", 40],
      [80, "LINK", "BUY", 150],
      [60, "ETH", "SELL", 1.2],
      [42, "BTC", "BUY", 0.04],
      [28, "DOGE", "BUY", 8000],
      [12, "SOL", "SELL", 10],
      [5, "AVAX", "BUY", 30],
      [2, "BTC", "BUY", 0.02],
    ];
    this.deposit(100_000, t0 - 200 * DAY, "Bank transfer");
    this.deposit(25_000, t0 - 45 * DAY, "Bank transfer");
    for (const [daysAgo, s, side, qty] of fills) {
      const t = t0 - daysAgo * DAY + 3 * HOUR;
      const price = this.priceAt(s, t);
      const order: Order = {
        id: newId("ORD"),
        symbol: s,
        side,
        type: "MARKET",
        qty,
        status: "FILLED",
        source: "MANUAL",
        createdAt: t,
        updatedAt: t,
        fee: 0,
      };
      this.applyFill(order, price, TAKER_FEE, t);
      this.state.orders.unshift(order);
    }
    // Recurring buys that already ran, then the plans.
    for (let w = 6; w >= 1; w--) {
      const t = t0 - w * 7 * DAY + 2 * HOUR;
      const price = this.priceAt("ETH", t);
      const order: Order = {
        id: newId("ORD"),
        symbol: "ETH",
        side: "BUY",
        type: "MARKET",
        qty: round8(50 / price),
        status: "FILLED",
        source: "RECURRING",
        createdAt: t,
        updatedAt: t,
        fee: 0,
      };
      this.applyFill(order, price, TAKER_FEE, t);
      this.state.orders.unshift(order);
    }
    this.state.orders.sort((a, b) => b.createdAt - a.createdAt);
    this.state.recurring = [
      { id: newId("REC"), symbol: "BTC", usd: 25, frequency: "DAILY", nextRun: t0 + 45_000, active: true, createdAt: t0 - 3 * DAY, runs: 0 },
      { id: newId("REC"), symbol: "ETH", usd: 50, frequency: "WEEKLY", nextRun: t0 + 3 * DAY, active: true, createdAt: t0 - 43 * DAY, runs: 6 },
    ];
    // Open orders resting on the book.
    const open = (symbol: Symbol, side: "BUY" | "SELL", type: "LIMIT" | "STOP", qty: number, mult: number): Order => {
      const px = roundTo(DEF[symbol].price * mult, DEF[symbol].tick);
      return {
        id: newId("ORD"),
        symbol,
        side,
        type,
        qty,
        limitPrice: type === "LIMIT" ? px : undefined,
        stopPrice: type === "STOP" ? px : undefined,
        status: "OPEN",
        source: "MANUAL",
        createdAt: t0 - 5 * HOUR,
        updatedAt: t0 - 5 * HOUR,
        fee: 0,
      };
    };
    this.state.orders.unshift(open("BTC", "BUY", "LIMIT", 0.02, 0.975), open("ETH", "SELL", "STOP", 1, 0.94), open("SOL", "SELL", "LIMIT", 10, 1.045));
    // Ledger newest first, with running balances recomputed in time order.
    const txs = [...this.state.transactions].sort((a, b) => a.t - b.t);
    let bal = 0;
    for (const x of txs) {
      bal = round2(bal + x.amount);
      x.balance = bal;
    }
    this.state.transactions = txs.reverse();
  }

  /* ----- queries ----- */

  asset(symbol: Symbol): Asset {
    const a = this.state.assets.find((x) => x.symbol === symbol);
    if (!a) throw new Error("unknown symbol " + symbol);
    return a;
  }

  priceAt(symbol: Symbol, t: number): number {
    const h = this.history[symbol];
    if (h.live.length && t >= h.live[0].t) {
      const i = lastAtOrBefore(h.live, t);
      return h.live[Math.max(0, i)].p;
    }
    const i = lastAtOrBefore(h.past, t);
    return h.past[Math.max(0, i)].p;
  }

  series(symbol: Symbol, range: Range): PricePoint[] {
    const h = this.history[symbol];
    const now = this.state.now;
    const start = rangeStart(range, now);
    const from = Math.max(0, lastAtOrBefore(h.past, start));
    const pts = h.past.slice(from).concat(h.live);
    const out = downsample(pts, MAX_POINTS);
    const last = out[out.length - 1];
    const price = this.asset(symbol).price;
    if (!last || last.t < now) out.push({ t: now, p: price });
    return out;
  }

  candles(symbol: Symbol, range: Range, count = 64): Candle[] {
    const h = this.history[symbol];
    const now = this.state.now;
    const start = rangeStart(range, now);
    const from = Math.max(0, lastAtOrBefore(h.past, start));
    const pts = h.past.slice(from).concat(h.live);
    if (pts.length < 2) return [];
    const span = (now - pts[0].t) / count;
    const out: Candle[] = [];
    let i = 0;
    for (let k = 0; k < count; k++) {
      const end = pts[0].t + (k + 1) * span;
      const bucket: number[] = [];
      while (i < pts.length && pts[i].t <= end) bucket.push(pts[i++].p);
      if (!bucket.length) {
        const prev = out[out.length - 1];
        if (prev) out.push({ t: end - span, o: prev.c, h: prev.c, l: prev.c, c: prev.c, v: 0 });
        continue;
      }
      const o = out.length ? out[out.length - 1].c : bucket[0];
      const c = bucket[bucket.length - 1];
      const rand = mulberry32(seedOf(symbol + k + range));
      out.push({
        t: end - span,
        o,
        h: Math.max(o, ...bucket),
        l: Math.min(o, ...bucket),
        c,
        v: (DEF[symbol].volume / count) * (0.5 + rand() + Math.abs(c - o) / Math.max(o, 1e-9) * 20),
      });
    }
    const lastC = out[out.length - 1];
    if (lastC) {
      const p = this.asset(symbol).price;
      lastC.c = p;
      lastC.h = Math.max(lastC.h, p);
      lastC.l = Math.min(lastC.l, p);
    }
    return out;
  }

  book(symbol: Symbol): OrderBook {
    const cached = this.books[symbol];
    if (cached) return cached;
    const a = this.asset(symbol);
    const rand = mulberry32(seedOf(symbol + this.state.version));
    const step = Math.max(a.tick, roundTo(a.price * 0.0004, a.tick));
    const unit = 2500 / a.price;
    const side = (dir: 1 | -1): BookLevel[] => {
      let total = 0;
      const out: BookLevel[] = [];
      for (let k = 1; k <= 16; k++) {
        const size = round8(unit * (0.4 + rand() * 2.2) * (1 + k / 6));
        total = round8(total + size);
        out.push({ price: roundTo(a.price + dir * step * (k - 0.5), a.tick), size, total });
      }
      return out;
    };
    const b: OrderBook = { symbol, bids: side(-1), asks: side(1), spread: step };
    // Our own resting limit orders show up on the book.
    for (const o of this.state.orders) {
      if (o.symbol !== symbol || o.status !== "OPEN" || o.type !== "LIMIT" || o.limitPrice === undefined) continue;
      const levels = o.side === "BUY" ? b.bids : b.asks;
      const lv = levels.find((l) => Math.abs(l.price - (o.limitPrice as number)) < step / 2);
      if (lv) lv.size = round8(lv.size + o.qty);
    }
    this.books[symbol] = b;
    return b;
  }

  position(symbol: Symbol) {
    const p = this.state.positions[symbol];
    const qty = round8(p.lots.reduce((s, l) => s + l.qty, 0));
    const cost = p.lots.reduce((s, l) => s + l.qty * l.price, 0);
    const price = this.asset(symbol).price;
    return {
      qty,
      avgCost: qty ? cost / qty : 0,
      costBasis: cost,
      value: qty * price,
      unrealized: qty * price - cost,
      realized: p.realizedPnl,
      lots: p.lots,
    };
  }

  reserved() {
    let cash = 0;
    const qty = emptyRecord(() => 0);
    for (const o of this.state.orders) {
      if (o.status !== "OPEN") continue;
      const px = o.limitPrice ?? o.stopPrice ?? this.asset(o.symbol).price;
      if (o.side === "BUY") cash += o.qty * px * (1 + TAKER_FEE);
      else qty[o.symbol] = round8(qty[o.symbol] + o.qty);
    }
    return { cash: round2(cash), qty };
  }

  buyingPower(): number {
    return Math.max(0, round2(this.state.cash - this.reserved().cash));
  }

  availableQty(symbol: Symbol): number {
    return Math.max(0, round8(this.position(symbol).qty - this.reserved().qty[symbol]));
  }

  totals() {
    let invested = 0;
    let unrealized = 0;
    let realized = 0;
    for (const s of SYMBOLS) {
      const p = this.position(s);
      invested += p.value;
      unrealized += p.unrealized;
      realized += p.realized;
    }
    const equity = this.state.cash + invested;
    const dayAgo = this.equityAt(this.state.now - DAY);
    return { equity, invested, unrealized, realized, cash: this.state.cash, dayChange: equity - dayAgo, dayChangePct: dayAgo ? ((equity - dayAgo) / dayAgo) * 100 : 0 };
  }

  /** Account value at a past moment: cash and holdings replayed from the ledger, valued at that moment's prices. */
  equityAt(t: number): number {
    let cash = 0;
    const qty = emptyRecord(() => 0);
    const txs = this.state.transactions;
    for (let i = txs.length - 1; i >= 0; i--) {
      const x = txs[i];
      if (x.t > t) break;
      cash += x.amount;
      if (x.symbol && x.qty) qty[x.symbol] += x.kind === "SELL" ? -x.qty : x.qty;
    }
    let eq = cash;
    for (const s of SYMBOLS) if (qty[s] > 1e-12) eq += qty[s] * this.priceAt(s, t);
    return eq;
  }

  portfolioSeries(range: Range): EquityPoint[] {
    const base = this.series("BTC", range);
    const txs = [...this.state.transactions].reverse(); // oldest first
    let k = 0;
    let cash = 0;
    const qty = emptyRecord(() => 0);
    return base.map(({ t }) => {
      while (k < txs.length && txs[k].t <= t) {
        const x = txs[k++];
        cash += x.amount;
        if (x.symbol && x.qty) qty[x.symbol] += x.kind === "SELL" ? -x.qty : x.qty;
      }
      let eq = cash;
      for (const s of SYMBOLS) if (qty[s] > 1e-12) eq += qty[s] * this.priceAt(s, t);
      return { t, equity: round2(eq) };
    });
  }

  private sparkFor(symbol: Symbol, now: number): number[] {
    const out: number[] = [];
    for (let i = 47; i >= 0; i--) out.push(this.priceAt(symbol, now - i * 30 * MIN));
    return out;
  }

  /* ----- feed ----- */

  private onTicks(msgs: TickerMessage[], ts: number) {
    const feedUp = this.circuit("marketData").up;
    let assets = this.state.assets;
    if (feedUp && msgs.length) {
      this.lastPriceAt = ts;
      const bySym = new Map(msgs.map((m) => [m.symbol, m.price]));
      this.sparkCounter += 1;
      const rebuildSpark = this.sparkCounter % 20 === 0;
      assets = assets.map((a) => {
        const price = bySym.get(a.symbol);
        if (price === undefined) return a;
        this.history[a.symbol].live.push({ t: ts, p: price });
        const live = this.history[a.symbol].live;
        if (live.length > 4000) live.splice(0, live.length - 4000);
        const spark = rebuildSpark ? this.sparkFor(a.symbol, ts) : [...a.spark.slice(0, -1), price];
        return { ...a, prevPrice: a.price, price, high24h: Math.max(a.high24h, price), low24h: Math.min(a.low24h, price), spark };
      });
    } else if (!feedUp && this.socket) {
      // The feed is down: keep the socket's prices in step with the last real price.
      for (const a of assets) this.socket.setPrice(a.symbol, a.price);
    }
    this.books = {};
    const circuits = this.state.circuits.map((c) => (c.state === "OPEN" && ts >= c.openUntil ? { ...c, state: "HALF_OPEN" as const } : c));
    const toasts = this.state.toasts.filter((t) => ts - t.t < TOAST_MS);
    this.state = { ...this.state, assets, now: ts, circuits, toasts, usMarketOpen: isUsMarketOpen(ts) };
    this.signalTick += 1;
    if (this.signalTick % 2 === 0) this.state = { ...this.state, signals: this.computeSignals(ts) };
    this.triggerOrders(ts);
    this.runRecurring(ts);
    if (this.signalTick % 4 === 0) this.runStrategy(ts);
    this.emit({});
  }

  /* ----- circuits ----- */

  private circuit(id: ServiceId): Circuit {
    return this.state.circuits.find((c) => c.service === id) as Circuit;
  }

  private setCircuit(id: ServiceId, patch: Partial<Circuit>) {
    this.state = { ...this.state, circuits: this.state.circuits.map((c) => (c.service === id ? { ...c, ...patch } : c)) };
  }

  /** Preview only: would a call go through right now? */
  private circuitAllows(id: ServiceId): boolean {
    const c = this.circuit(id);
    if (c.state === "OPEN" && this.state.now < c.openUntil) return false;
    return c.up;
  }

  /** A real call: counts failures and opens the breaker after 3 in a row. */
  private callService(id: ServiceId): { ok: true } | { ok: false; fastFail: boolean } {
    const c = this.circuit(id);
    const now = Date.now();
    if (c.state === "OPEN" && now < c.openUntil) return { ok: false, fastFail: true };
    if (c.up) {
      this.setCircuit(id, { state: "CLOSED", failures: 0, openUntil: 0 });
      return { ok: true };
    }
    const failures = c.failures + 1;
    if (c.state === "HALF_OPEN" || failures >= CIRCUIT_FAILS) {
      this.setCircuit(id, { state: "OPEN", failures, openUntil: now + CIRCUIT_OPEN_MS });
      this.toast("error", `${c.label}: circuit open`, "Calls fail fast for 10 seconds, then one trial call is let through.");
    } else this.setCircuit(id, { failures });
    return { ok: false, fastFail: false };
  }

  setServiceUp(id: ServiceId, up: boolean) {
    this.setCircuit(id, { up });
    const c = this.circuit(id);
    this.toast(up ? "success" : "error", `${c.label} ${up ? "back up" : "down"}`, up ? "The breaker closes on the next good call." : "Orders that need it are rejected (fail-closed).");
    this.emit({});
  }

  /* ----- checks, quotes and orders ----- */

  /** Price the order would fill at now (taker side) or its trigger price. */
  private execPrice(d: OrderDraft): number {
    const a = this.asset(d.symbol);
    if (d.type === "LIMIT" && d.limitPrice) return d.limitPrice;
    if (d.type === "STOP" && d.stopPrice) return d.stopPrice;
    return roundTo(a.price * (d.side === "BUY" ? 1 + SLIPPAGE : 1 - SLIPPAGE), a.tick);
  }

  private feeRateFor(d: OrderDraft): number {
    if (d.type !== "LIMIT" || !d.limitPrice) return TAKER_FEE;
    const p = this.asset(d.symbol).price;
    const marketable = d.side === "BUY" ? d.limitPrice >= p : d.limitPrice <= p;
    return marketable ? TAKER_FEE : MAKER_FEE;
  }

  quote(d: OrderDraft): Quote {
    const a = this.asset(d.symbol);
    const price = this.execPrice(d);
    const notional = round2(d.qty * price);
    const feeRate = this.feeRateFor(d);
    const fee = round2(notional * feeRate);
    const total = d.side === "BUY" ? round2(notional + fee) : round2(notional - fee);
    const L = this.state.limits;
    const now = this.state.now;
    const recent = this.orderTimes.filter((t) => now - t < L.windowMs).length;
    const checks: CheckResult[] = [];
    const add = (name: string, ok: boolean, detail?: string) => checks.push({ name, ok, detail });

    add("Rate limit", recent < L.ordersPerWindow, recent < L.ordersPerWindow ? `${recent} of ${L.ordersPerWindow} in 10 s` : `too many orders (429): ${L.ordersPerWindow} per 10 seconds`);
    const fresh = this.circuitAllows("marketData") && now - this.lastPriceAt < 5_000;
    add("Fresh market price", fresh, fresh ? "live" : "market price unavailable (fail-closed)");
    const posOk = this.circuitAllows("position");
    add("Position data", posOk, posOk ? "reachable" : this.circuit("position").state === "OPEN" ? "position service circuit open (fail-closed)" : "position data unavailable (fail-closed)");
    const killed = this.state.risk[d.symbol].status === "KILLED";
    add("Kill switch", !killed, killed ? `${d.symbol} halted: loss limit breached` : `${d.symbol} active`);
    const sizeOk = d.qty > 0 && notional >= 1;
    add("Order size", sizeOk, sizeOk ? `${fmtQty(d.qty, 8)} ${d.symbol}` : "minimum order is $1.00");
    const valueOk = notional <= L.maxOrderUsd;
    add("Order value", valueOk, valueOk ? `${fmtUsd(notional)} of ${fmtUsd(L.maxOrderUsd)} max` : `order value ${fmtUsd(notional)} above your max ${fmtUsd(L.maxOrderUsd)}`);
    if (d.type !== "MARKET") {
      const ref = d.type === "LIMIT" ? d.limitPrice : d.stopPrice;
      const dist = ref ? Math.abs(ref - a.price) / a.price : 1;
      const priceOk = !!ref && ref > 0 && dist <= L.fatFingerPct;
      add("Price check", priceOk, priceOk ? `${(dist * 100).toFixed(2)}% from market` : `price more than ${L.fatFingerPct * 100}% away from market (fat-finger)`);
      if (d.type === "STOP" && ref) {
        const right = d.side === "SELL" ? ref < a.price : ref > a.price;
        add("Stop side", right, right ? "triggers on the way " + (d.side === "SELL" ? "down" : "up") : d.side === "SELL" ? "a sell stop must be below the market" : "a buy stop must be above the market");
      }
    }
    if (d.side === "BUY") {
      const bp = this.buyingPower();
      add("Buying power", total <= bp, total <= bp ? `${fmtUsd(bp)} available` : `not enough cash: need ${fmtUsd(total)}, available ${fmtUsd(bp)}`);
    } else {
      const have = this.availableQty(d.symbol);
      add("Holdings", d.qty <= have + 1e-9, d.qty <= have + 1e-9 ? `${fmtQty(have, 8)} ${d.symbol} available` : `not enough ${d.symbol} to sell: available ${fmtQty(have, 8)}`);
    }
    const engOk = this.circuitAllows("engine");
    add("Matching engine", engOk, engOk ? "reachable (gRPC, mTLS)" : this.circuit("engine").state === "OPEN" ? "matching engine circuit open (failing fast, retry later)" : "matching engine unreachable");
    return { draft: d, price, notional, fee, feeRate, total, checks, ok: checks.every((c) => c.ok) };
  }

  place(d: OrderDraft): PlaceResult {
    const now = Date.now();
    this.state = { ...this.state, now };
    // Service calls happen for real here, so breakers count failures.
    const pos = this.callService("position");
    const q = this.quote(d);
    const failed = q.checks.find((c) => !c.ok);
    let reason = failed?.detail;
    if (!reason && !pos.ok) reason = "position data unavailable (fail-closed)";
    if (!reason) {
      const eng = this.callService("engine");
      if (!eng.ok) reason = eng.fastFail ? "matching engine circuit open (failing fast, retry later)" : "matching engine unreachable";
    }
    this.orderTimes = [...this.orderTimes.filter((t) => now - t < this.state.limits.windowMs), now];
    const order: Order = {
      id: newId("ORD"),
      symbol: d.symbol,
      side: d.side,
      type: d.type,
      qty: round8(d.qty),
      limitPrice: d.limitPrice,
      stopPrice: d.stopPrice,
      status: "OPEN",
      source: d.source ?? "MANUAL",
      createdAt: now,
      updatedAt: now,
      fee: 0,
    };
    if (reason) {
      order.status = "REJECTED";
      order.reason = reason;
      this.state = { ...this.state, orders: [order, ...this.state.orders] };
      this.toast("error", "Order rejected", reason);
      this.emit({});
      return { ok: false, order, message: reason };
    }
    const a = this.asset(d.symbol);
    let message = "";
    if (d.type === "MARKET") {
      this.applyFill(order, q.price, TAKER_FEE, now);
    } else if (d.type === "LIMIT" && d.limitPrice && (d.side === "BUY" ? d.limitPrice >= a.price : d.limitPrice <= a.price)) {
      // Marketable limit: fills now at the better of market and limit.
      const px = d.side === "BUY" ? Math.min(d.limitPrice, this.execPrice({ ...d, type: "MARKET" })) : Math.max(d.limitPrice, this.execPrice({ ...d, type: "MARKET" }));
      this.applyFill(order, px, TAKER_FEE, now);
    } else {
      message = d.type === "LIMIT" ? `Resting on the book at ${fmtUsd(d.limitPrice ?? 0, true)}` : `Stop set at ${fmtUsd(d.stopPrice ?? 0, true)}`;
    }
    this.state = { ...this.state, orders: [order, ...this.state.orders] };
    const verb = d.side === "BUY" ? "Buy" : "Sell";
    if (order.status === "FILLED") {
      this.fillToast(`${verb} ${fmtQty(order.qty, 8)} ${d.symbol} filled`, `${fmtUsd(order.fillPrice ?? 0, true)} each · fee ${fmtUsd(order.fee)}`);
      message = `Filled at ${fmtUsd(order.fillPrice ?? 0, true)}`;
    } else this.toast("info", `${verb} ${d.type.toLowerCase()} order placed`, message);
    this.emit({});
    return { ok: true, order, message };
  }

  cancel(id: string) {
    const o = this.state.orders.find((x) => x.id === id);
    if (!o || o.status !== "OPEN") return;
    if (!this.circuitAllows("engine")) {
      this.toast("error", "Cancel failed", "Matching engine unreachable. Try again when it is back.");
      this.emit({});
      return;
    }
    const now = Date.now();
    this.state = { ...this.state, orders: this.state.orders.map((x) => (x.id === id ? { ...x, status: "CANCELLED", reason: "cancelled by you", updatedAt: now } : x)) };
    this.toast("info", "Order cancelled", `${o.side} ${fmtQty(o.qty, 8)} ${o.symbol}`);
    this.emit({});
  }

  convert(from: Symbol, to: Symbol, fromQty: number): PlaceResult {
    if (from === to) return { ok: false, message: "Pick two different assets." };
    const now = Date.now();
    this.state = { ...this.state, now };
    const pos = this.callService("position");
    const sellQ = this.quote({ symbol: from, side: "SELL", type: "MARKET", qty: fromQty });
    const toKilled = this.state.risk[to].status === "KILLED";
    let reason = sellQ.checks.find((c) => !c.ok)?.detail ?? (toKilled ? `${to} halted: loss limit breached` : undefined);
    if (!reason && !pos.ok) reason = "position data unavailable (fail-closed)";
    if (!reason) {
      const eng = this.callService("engine");
      if (!eng.ok) reason = eng.fastFail ? "matching engine circuit open (failing fast, retry later)" : "matching engine unreachable";
    }
    this.orderTimes = [...this.orderTimes.filter((t) => now - t < this.state.limits.windowMs), now];
    if (reason) {
      this.toast("error", "Convert rejected", reason);
      this.emit({});
      return { ok: false, message: reason };
    }
    const fromPx = this.execPrice({ symbol: from, side: "SELL", type: "MARKET", qty: fromQty });
    const toPx = this.execPrice({ symbol: to, side: "BUY", type: "MARKET", qty: 1 });
    const gross = fromQty * fromPx;
    const fee = round2(gross * CONVERT_FEE);
    const toQty = round8((gross - fee) / toPx);
    const sell: Order = { id: newId("ORD"), symbol: from, side: "SELL", type: "MARKET", qty: round8(fromQty), status: "OPEN", source: "CONVERT", createdAt: now, updatedAt: now, fee: 0 };
    const buy: Order = { id: newId("ORD"), symbol: to, side: "BUY", type: "MARKET", qty: toQty, status: "OPEN", source: "CONVERT", createdAt: now, updatedAt: now, fee: 0 };
    this.applyFill(sell, fromPx, CONVERT_FEE, now, true);
    this.applyFill(buy, toPx, 0, now, true);
    this.addTx({ t: now, kind: "CONVERT", symbol: from, qty: -sell.qty, price: fromPx, amount: round2(gross - sell.fee), detail: `Convert ${fmtQty(sell.qty, 8)} ${from} to ${to}` });
    this.addTx({ t: now, kind: "CONVERT", symbol: to, qty: buy.qty, price: toPx, amount: -round2(buy.qty * toPx), detail: `Receive ${fmtQty(buy.qty, 8)} ${to}` });
    this.state = { ...this.state, orders: [buy, sell, ...this.state.orders] };
    this.fillToast(`Converted to ${fmtQty(toQty, 8)} ${to}`, `From ${fmtQty(fromQty, 8)} ${from} · fee ${fmtUsd(fee)}`);
    this.emit({});
    return { ok: true, order: buy, message: `You got ${fmtQty(toQty, 8)} ${to}.` };
  }

  private applyFill(order: Order, price: number, feeRate: number, t: number, skipTx = false) {
    const notional = round2(order.qty * price);
    const fee = round2(notional * feeRate);
    const P = this.state.positions[order.symbol];
    let lots: Lot[] = P.lots.map((l) => ({ ...l }));
    let realized = P.realizedPnl;
    let cash: number;
    if (order.side === "BUY") {
      lots.push({ qty: order.qty, price, t });
      cash = round2(this.state.cash - notional - fee);
    } else {
      let left = order.qty;
      while (left > 1e-12 && lots.length) {
        const lot = lots[0];
        const m = Math.min(left, lot.qty);
        realized += (price - lot.price) * m;
        lot.qty = round8(lot.qty - m);
        left = round8(left - m);
        if (lot.qty <= 1e-12) lots = lots.slice(1);
      }
      cash = round2(this.state.cash + notional - fee);
    }
    order.status = "FILLED";
    order.fillPrice = price;
    order.fee = fee;
    order.updatedAt = t;
    this.state = {
      ...this.state,
      cash,
      positions: { ...this.state.positions, [order.symbol]: { symbol: order.symbol, lots, realizedPnl: round2(realized) } },
    };
    if (!skipTx) {
      const amount = order.side === "BUY" ? -round2(notional + fee) : round2(notional - fee);
      this.addTx({
        t,
        kind: order.side,
        symbol: order.symbol,
        qty: order.qty,
        price,
        amount,
        detail: `${order.side === "BUY" ? "Buy" : "Sell"} ${fmtQty(order.qty, 8)} ${order.symbol} @ ${fmtUsd(price, true)} (fee ${fmtUsd(fee)})`,
      });
    }
    // Convert legs write one CONVERT line each in convert().
    this.postTradeRisk(order.symbol, t);
  }

  private addTx(x: Omit<Transaction, "id" | "balance">) {
    const prev = this.state.transactions[0];
    const balance = round2((prev ? prev.balance : 0) + x.amount);
    this.state = { ...this.state, transactions: [{ ...x, id: newId("TX"), balance }, ...this.state.transactions] };
  }

  private deposit(amount: number, t: number, detail: string) {
    this.state = { ...this.state, cash: round2(this.state.cash + amount) };
    this.addTx({ t, kind: "DEPOSIT", amount, detail });
  }

  addFunds(amount: number) {
    if (!(amount > 0) || amount > 1_000_000) return;
    this.deposit(round2(amount), Date.now(), "Demo funds");
    this.toast("success", "Funds added", fmtUsd(amount));
    this.emit({});
  }

  private postTradeRisk(symbol: Symbol, t: number) {
    const loss = -this.state.positions[symbol].realizedPnl;
    const R = this.state.risk[symbol];
    if (loss > this.state.limits.maxLossPerSymbol && R.status === "ACTIVE") {
      const detail = `realized loss ${fmtUsd(loss)} > limit ${fmtUsd(this.state.limits.maxLossPerSymbol)}`;
      this.state = { ...this.state, risk: { ...this.state.risk, [symbol]: { status: "KILLED", trippedAt: t, reason: detail } } };
      this.riskEvent(symbol, "LOSS_BREACH", detail, t);
      this.riskEvent(symbol, "KILL_TRIPPED", "new orders on this symbol are blocked", t);
      if (this.notifyPrefs.risk) this.toast("error", `Kill switch tripped on ${symbol}`, detail);
    }
  }

  private riskEvent(symbol: Symbol, type: RiskEvent["type"], detail: string, t: number) {
    this.state = { ...this.state, riskEvents: [{ id: newId("RISK"), t, symbol, type, detail }, ...this.state.riskEvents].slice(0, 100) };
  }

  resetKillSwitch(symbol: Symbol) {
    if (this.state.risk[symbol].status !== "KILLED") return;
    const t = Date.now();
    this.state = { ...this.state, risk: { ...this.state.risk, [symbol]: { status: "ACTIVE" } } };
    this.riskEvent(symbol, "KILL_RESET", `manual reset by ${this.state.accountId}`, t);
    this.toast("info", `${symbol} trading resumed`, "If realized loss is still over the limit, the next fill trips it again.");
    this.emit({});
  }

  setLossLimit(v: number) {
    if (!(v > 0)) return;
    this.state = { ...this.state, limits: { ...this.state.limits, maxLossPerSymbol: round2(v) } };
    for (const s of SYMBOLS) this.postTradeRisk(s, Date.now());
    this.emit({});
  }

  /* ----- triggers and recurring ----- */

  private triggerOrders(now: number) {
    if (!this.circuitAllows("engine")) return;
    const open = this.state.orders.filter((o) => o.status === "OPEN");
    for (const o of open) {
      const a = this.asset(o.symbol);
      if (o.type === "LIMIT" && o.limitPrice !== undefined) {
        const hit = o.side === "BUY" ? a.price <= o.limitPrice : a.price >= o.limitPrice;
        if (!hit) continue;
        if (o.side === "BUY" && this.state.cash < o.qty * o.limitPrice * (1 + MAKER_FEE)) continue;
        const copy = { ...o };
        this.applyFill(copy, o.limitPrice, MAKER_FEE, now);
        this.replaceOrder(copy);
        this.fillToast(`Limit ${o.side.toLowerCase()} filled: ${fmtQty(o.qty, 8)} ${o.symbol}`, `${fmtUsd(o.limitPrice, true)} each · maker fee ${fmtUsd(copy.fee)}`);
      } else if (o.type === "STOP" && o.stopPrice !== undefined) {
        const hit = o.side === "SELL" ? a.price <= o.stopPrice : a.price >= o.stopPrice;
        if (!hit) continue;
        if (this.state.risk[o.symbol].status === "KILLED" && o.side === "BUY") continue;
        const px = this.execPrice({ symbol: o.symbol, side: o.side, type: "MARKET", qty: o.qty });
        const copy = { ...o };
        this.applyFill(copy, px, TAKER_FEE, now);
        this.replaceOrder(copy);
        this.fillToast(`Stop triggered: ${o.side.toLowerCase()} ${fmtQty(o.qty, 8)} ${o.symbol}`, `Filled at ${fmtUsd(px, true)}`);
      }
    }
  }

  private replaceOrder(o: Order) {
    this.state = { ...this.state, orders: this.state.orders.map((x) => (x.id === o.id ? o : x)) };
  }

  private runRecurring(now: number) {
    for (const plan of this.state.recurring) {
      if (!plan.active || plan.nextRun > now) continue;
      const price = this.asset(plan.symbol).price;
      const qty = round8(plan.usd / (price * (1 + TAKER_FEE)));
      const r = this.place({ symbol: plan.symbol, side: "BUY", type: "MARKET", qty, source: "RECURRING" });
      this.state = {
        ...this.state,
        recurring: this.state.recurring.map((p) => (p.id === plan.id ? { ...p, nextRun: p.nextRun + FREQ_MS[p.frequency], runs: p.runs + (r.ok ? 1 : 0) } : p)),
      };
    }
  }

  addRecurring(symbol: Symbol, usd: number, frequency: Frequency) {
    if (!(usd >= 1)) return;
    const now = Date.now();
    const plan: RecurringPlan = { id: newId("REC"), symbol, usd: round2(usd), frequency, nextRun: now + FREQ_MS[frequency], active: true, createdAt: now, runs: 0 };
    this.state = { ...this.state, recurring: [plan, ...this.state.recurring] };
    this.toast("success", "Recurring buy created", `${fmtUsd(usd)} of ${symbol} ${frequency.toLowerCase()}`);
    this.emit({});
  }

  toggleRecurring(id: string) {
    this.state = { ...this.state, recurring: this.state.recurring.map((p) => (p.id === id ? { ...p, active: !p.active } : p)) };
    this.emit({});
  }

  removeRecurring(id: string) {
    this.state = { ...this.state, recurring: this.state.recurring.filter((p) => p.id !== id) };
    this.toast("info", "Recurring buy removed");
    this.emit({});
  }

  runRecurringNow(id: string) {
    const plan = this.state.recurring.find((p) => p.id === id);
    if (!plan) return;
    this.state = { ...this.state, recurring: this.state.recurring.map((p) => (p.id === id ? { ...p, nextRun: Date.now() } : p)) };
    this.runRecurring(Date.now());
    this.emit({});
  }

  /* ----- AI signals and the strategy runner ----- */

  /** Rule-based model on recent prices: trend (fast vs slow average), momentum and RSI. */
  private computeSignals(now: number): Record<Symbol, Signal> {
    const out = {} as Record<Symbol, Signal>;
    for (const s of SYMBOLS) {
      const h = this.history[s];
      const recent = h.past.slice(-288).concat(h.live);
      // 5-minute closes: keep one point per 5 minutes so live ticks do not swamp the model
      const closes: number[] = [];
      let lastT = 0;
      for (const p of recent) {
        if (p.t - lastT >= 5 * MIN || closes.length === 0) {
          closes.push(p.p);
          lastT = p.t;
        } else closes[closes.length - 1] = p.p;
      }
      const price = this.asset(s).price;
      closes[closes.length - 1] = price;
      out[s] = signalFrom(s, closes, DEF[s].vol, now);
    }
    return out;
  }

  setStrategy(patch: Partial<Omit<StrategySettings, "log">>) {
    const next = { ...this.state.strategy, ...patch };
    next.minConfidence = Math.min(95, Math.max(55, Math.round(next.minConfidence)));
    next.orderUsd = Math.min(this.state.limits.maxOrderUsd, Math.max(10, round2(next.orderUsd)));
    const turnedOn = patch.on === true && !this.state.strategy.on;
    const turnedOff = patch.on === false && this.state.strategy.on;
    this.state = { ...this.state, strategy: next };
    if (turnedOn) this.toast("info", "Strategy runner on", `Trades ${fmtUsd(next.orderUsd)} when a signal reaches ${next.minConfidence}% confidence. Every order goes through the same risk checks.`);
    if (turnedOff) this.toast("info", "Strategy runner off");
    this.emit({});
  }

  private runStrategy(now: number) {
    const st = this.state.strategy;
    if (!st.on) return;
    const log = [...st.log];
    const symbols = st.watchlistOnly ? this.state.watchlist : SYMBOLS;
    for (const s of symbols) {
      const sig = this.state.signals[s];
      if (!sig || sig.action === "HOLD" || sig.confidence < st.minConfidence) continue;
      const recent = this.state.orders.find((o) => o.symbol === s && o.source === "STRATEGY" && now - o.createdAt < 60_000);
      if (recent) continue;
      const price = this.asset(s).price;
      const held = this.availableQty(s);
      let qty = 0;
      if (sig.action === "BUY") {
        if (this.position(s).value >= st.orderUsd * 3) continue; // cap the size the runner builds per asset
        qty = round8(st.orderUsd / (price * (1 + TAKER_FEE)));
      } else {
        if (held <= 0) continue; // long-only: sell what it holds, never short
        qty = round8(Math.min(held, st.orderUsd / price));
      }
      if (qty <= 0) continue;
      const r = this.place({ symbol: s, side: sig.action, type: "MARKET", qty, source: "STRATEGY" });
      log.unshift({ t: now, symbol: s, action: sig.action, confidence: sig.confidence, ok: r.ok, text: r.ok ? `${sig.action === "BUY" ? "Bought" : "Sold"} ${fmtQty(qty, 6)} ${s} at ${sig.confidence}% confidence` : `Rejected: ${r.message}` });
    }
    this.state = { ...this.state, strategy: { ...this.state.strategy, log: log.slice(0, 40) } };
  }

  /* ----- watchlist and toasts ----- */

  toggleWatch(symbol: Symbol) {
    const w = this.state.watchlist;
    this.emit({ watchlist: w.includes(symbol) ? w.filter((s) => s !== symbol) : [...w, symbol] });
  }

  toast(kind: Toast["kind"], title: string, body?: string) {
    const t: Toast = { id: newId("T"), t: Date.now(), kind, title, body };
    this.state = { ...this.state, toasts: [...this.state.toasts.slice(-3), t] };
  }

  notify(kind: Toast["kind"], title: string, body?: string) {
    this.toast(kind, title, body);
    this.emit({});
  }

  dismissToast(id: string) {
    this.emit({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }
}

/** New York regular session, Monday to Friday 9:30 to 16:00. */
function defaultStrategy(): StrategySettings {
  return { on: false, minConfidence: 75, orderUsd: 1_000, watchlistOnly: true, log: [] };
}

function ema(values: number[], n: number): number {
  const k = 2 / (n + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function signalFrom(symbol: Symbol, closes: number[], dailyVol: number, now: number): Signal {
  const n = closes.length;
  if (n < 30) {
    return { symbol, action: "HOLD", confidence: 50, score: 0, trendPct: 0, momentumPct: 0, rsi: 50, z: 0, reasons: ["Not enough price history yet."], t: now };
  }
  const fast = ema(closes.slice(-60), 12);
  const slow = ema(closes.slice(-120), 48);
  const trendPct = ((fast - slow) / slow) * 100;
  const last = closes[n - 1];
  const hourAgo = closes[Math.max(0, n - 13)];
  const momentumPct = ((last - hourAgo) / hourAgo) * 100;
  const rets: number[] = [];
  for (let i = Math.max(1, n - 60); i < n; i++) rets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
  let gain = 0;
  let loss = 0;
  for (const r of rets.slice(-14)) {
    if (r > 0) gain += r;
    else loss -= r;
  }
  const rsi = loss === 0 ? 100 : gain === 0 ? 0 : 100 - 100 / (1 + gain / loss);
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length) || 1e-9;
  const z = (rets[rets.length - 1] - mean) / sd;
  const unit = dailyVol * 100; // one day's typical move, in percent
  const trendScore = clamp(trendPct / (unit * 0.25), -1, 1);
  const momScore = clamp(momentumPct / (unit * 0.15), -1, 1);
  const rsiScore = rsi > 70 ? -(rsi - 70) / 30 : rsi < 30 ? (30 - rsi) / 30 : 0;
  let score = 0.55 * trendScore + 0.25 * momScore + 0.2 * rsiScore;
  if (Math.abs(z) > 3) score *= 0.6; // a shock move makes the model less sure
  score = clamp(score, -1, 1);
  const action: Signal["action"] = score > 0.2 ? "BUY" : score < -0.2 ? "SELL" : "HOLD";
  const confidence = action === "HOLD" ? Math.round(55 + (1 - Math.abs(score) / 0.2) * 25) : Math.min(95, Math.round(55 + ((Math.abs(score) - 0.2) / 0.8) * 40));
  const reasons: string[] = [];
  reasons.push(trendPct >= 0 ? `Short-term average is ${trendPct.toFixed(2)}% above the long-term average (uptrend).` : `Short-term average is ${Math.abs(trendPct).toFixed(2)}% below the long-term average (downtrend).`);
  reasons.push(`Price ${momentumPct >= 0 ? "rose" : "fell"} ${Math.abs(momentumPct).toFixed(2)}% in the last hour.`);
  reasons.push(rsi > 70 ? `RSI ${rsi.toFixed(0)}: it rose fast and may be stretched.` : rsi < 30 ? `RSI ${rsi.toFixed(0)}: it fell fast and may bounce.` : `RSI ${rsi.toFixed(0)}: neither stretched nor oversold.`);
  if (Math.abs(z) > 3) reasons.push(`Last move is unusual (${z.toFixed(1)} standard deviations), so confidence is lowered.`);
  return { symbol, action, confidence, score, trendPct, momentumPct, rsi, z, reasons, t: now };
}

export function isUsMarketOpen(t: number): boolean {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(new Date(t));
  const get = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  const wd = get("weekday");
  const mins = (parseInt(get("hour"), 10) % 24) * 60 + parseInt(get("minute"), 10);
  return !["Sat", "Sun"].includes(wd) && mins >= 570 && mins < 960;
}

export const engine = new MarketEngine();
