/* Financial models for the LedgerBull trading screen.
   Money is held in US dollars as numbers and rounded to cents at every
   balance change, so totals never drift. Quantities keep 8 decimals. */

export type Symbol =
  | "BTC"
  | "ETH"
  | "SOL"
  | "XRP"
  | "ADA"
  | "AVAX"
  | "LINK"
  | "DOGE"
  | "DOT"
  | "LTC";

export type Side = "BUY" | "SELL";
export type OrderType = "MARKET" | "LIMIT" | "STOP";
export type OrderStatus = "OPEN" | "FILLED" | "CANCELLED" | "REJECTED";
export type OrderSource = "MANUAL" | "RECURRING" | "CONVERT" | "STRATEGY";
export type Range = "1D" | "1W" | "1M" | "3M" | "YTD" | "1Y" | "ALL";
export type ChartView = "LINE" | "CANDLES" | "DEPTH";
export type Theme = "light" | "dark";
export type Frequency = "DAILY" | "WEEKLY" | "MONTHLY";
export type RiskStatus = "ACTIVE" | "KILLED";
export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";
export type ServiceId = "engine" | "position" | "marketData";

export interface PricePoint {
  t: number;
  p: number;
}

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface Asset {
  symbol: Symbol;
  name: string;
  /** Brand color of our own icon (a colored disc with the ticker letter). */
  color: string;
  price: number;
  /** Price at the previous tick, for the up/down flash. */
  prevPrice: number;
  /** Price 24 hours ago, for the 24h change. */
  open24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  circulatingSupply: number;
  /** Price tick size in dollars. */
  tick: number;
  /** Last 48 half-hour prices for the sparkline. */
  spark: number[];
}

export interface BookLevel {
  price: number;
  size: number;
  /** Running size from the best price outwards. */
  total: number;
}

export interface OrderBook {
  symbol: Symbol;
  bids: BookLevel[];
  asks: BookLevel[];
  spread: number;
}

export interface Order {
  id: string;
  symbol: Symbol;
  side: Side;
  type: OrderType;
  /** Coin quantity. */
  qty: number;
  limitPrice?: number;
  stopPrice?: number;
  status: OrderStatus;
  source: OrderSource;
  createdAt: number;
  updatedAt: number;
  fillPrice?: number;
  fee: number;
  /** Why it was rejected or cancelled. */
  reason?: string;
}

export interface Lot {
  qty: number;
  price: number;
  t: number;
}

export interface Position {
  symbol: Symbol;
  /** Open FIFO lots, oldest first. */
  lots: Lot[];
  realizedPnl: number;
}

export type TransactionKind = "DEPOSIT" | "BUY" | "SELL" | "FEE" | "CONVERT";

export interface Transaction {
  id: string;
  t: number;
  kind: TransactionKind;
  symbol?: Symbol;
  /** Coin quantity. For CONVERT lines it is signed: negative for the coin given up. */
  qty?: number;
  price?: number;
  /** Cash change, negative for money out. */
  amount: number;
  /** Cash balance after this line. */
  balance: number;
  detail: string;
}

export interface RecurringPlan {
  id: string;
  symbol: Symbol;
  usd: number;
  frequency: Frequency;
  nextRun: number;
  active: boolean;
  createdAt: number;
  runs: number;
}

export interface SymbolRisk {
  status: RiskStatus;
  trippedAt?: number;
  reason?: string;
}

export interface RiskLimits {
  /** Realized loss per symbol that trips the kill switch. */
  maxLossPerSymbol: number;
  maxOrderUsd: number;
  /** Limit and stop prices must be within this fraction of market. */
  fatFingerPct: number;
  /** Orders allowed per rate window. */
  ordersPerWindow: number;
  windowMs: number;
}

export interface Circuit {
  service: ServiceId;
  label: string;
  /** Switched off by the operator to simulate an outage. */
  up: boolean;
  state: CircuitState;
  failures: number;
  openUntil: number;
}

export interface CheckResult {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface OrderDraft {
  symbol: Symbol;
  side: Side;
  type: OrderType;
  qty: number;
  limitPrice?: number;
  stopPrice?: number;
  source?: OrderSource;
}

export interface Quote {
  draft: OrderDraft;
  /** Price used for the estimate. */
  price: number;
  notional: number;
  fee: number;
  feeRate: number;
  /** Cash out for buys, cash in for sells. */
  total: number;
  checks: CheckResult[];
  ok: boolean;
}

export interface PlaceResult {
  ok: boolean;
  order?: Order;
  message: string;
}

export interface Toast {
  id: string;
  t: number;
  kind: "success" | "error" | "info";
  title: string;
  body?: string;
}

export interface RiskEvent {
  id: string;
  t: number;
  symbol: Symbol;
  type: "LOSS_BREACH" | "KILL_TRIPPED" | "KILL_RESET";
  detail: string;
}

export type SignalAction = "BUY" | "SELL" | "HOLD";

/** Model output for one asset, from price data only. Not advice. */
export interface Signal {
  symbol: Symbol;
  action: SignalAction;
  /** 50 to 95: how strongly the inputs agree. */
  confidence: number;
  /** -1 (strong sell) to +1 (strong buy). */
  score: number;
  /** Fast vs slow moving average, in percent. */
  trendPct: number;
  /** Price change over the last hour, in percent. */
  momentumPct: number;
  /** 14-period relative strength index, 0 to 100. */
  rsi: number;
  /** How unusual the last move is, in standard deviations. */
  z: number;
  reasons: string[];
  t: number;
}

export interface StrategyLogLine {
  t: number;
  symbol: Symbol;
  action: SignalAction;
  confidence: number;
  ok: boolean;
  text: string;
}

export interface StrategySettings {
  on: boolean;
  minConfidence: number;
  orderUsd: number;
  /** Only trade assets on the watchlist. */
  watchlistOnly: boolean;
  log: StrategyLogLine[];
}

export interface MarketState {
  /** Engine clock, updated each tick. */
  now: number;
  version: number;
  assets: Asset[];
  cash: number;
  positions: Record<Symbol, Position>;
  orders: Order[];
  transactions: Transaction[];
  recurring: RecurringPlan[];
  watchlist: Symbol[];
  risk: Record<Symbol, SymbolRisk>;
  riskEvents: RiskEvent[];
  limits: RiskLimits;
  circuits: Circuit[];
  toasts: Toast[];
  /** US equity market hours (New York), shown next to the 24/7 crypto badge. */
  usMarketOpen: boolean;
  accountId: string;
  signals: Record<Symbol, Signal>;
  strategy: StrategySettings;
}
