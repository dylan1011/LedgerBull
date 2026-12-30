"use client";

import { useState } from "react";
import { engine } from "../engine";
import { fmtCompactUsd, fmtPct, fmtQty, fmtSignedUsd, fmtTime, fmtUsd, trendClass } from "../format";
import type { BookLevel, ChartView, Range, Side, Symbol } from "../types";
import { useMarket } from "../useMarket";
import { CandleChart, DepthChart, LineChart } from "./Charts";
import { CoinBadge, Icon } from "./Icon";
import { SignalCard } from "./SignalsPanel";

const RANGES: Range[] = ["1D", "1W", "1M", "3M", "YTD", "1Y", "ALL"];
const RANGE_LABEL: Record<Range, string> = { "1D": "Today", "1W": "Past week", "1M": "Past month", "3M": "Past 3 months", YTD: "Year to date", "1Y": "Past year", ALL: "All time" };

function RangePicker({ range, onChange }: { range: Range; onChange: (r: Range) => void }) {
  return (
    <div role="tablist" aria-label="Time range" className="flex gap-4 overflow-x-auto">
      {RANGES.map((r) => (
        <button key={r} type="button" role="tab" aria-selected={r === range} className="tx-tab text-sm" onClick={() => onChange(r)}>
          {r}
        </button>
      ))}
    </div>
  );
}

function Delta({ from, to, label }: { from: number; to: number; label: string }) {
  const d = to - from;
  const pct = from ? (d / from) * 100 : 0;
  return (
    <p className={`mt-1 text-sm font-semibold num ${trendClass(d)}`}>
      {fmtSignedUsd(d)} ({fmtPct(pct)}) <span className="font-medium text-tx-muted">{label}</span>
    </p>
  );
}

export function PortfolioHero() {
  useMarket();
  const [range, setRange] = useState<Range>("1D");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const t = engine.totals();
  const pts = engine.portfolioSeries(range).map((p) => ({ t: p.t, v: p.equity }));
  const first = pts.find((p) => p.v > 0)?.v ?? pts[0]?.v ?? 0;
  // Same point as the chart tooltip, read from the live series on every tick.
  const hover = hoverIdx === null ? null : (pts[Math.min(hoverIdx, pts.length - 1)] ?? null);
  const shown = hover ? hover.v : t.equity;
  return (
    <section aria-labelledby="pf-h" className="scroll-mt-20" id="portfolio">
      <p id="pf-h" className="text-sm font-semibold text-tx-muted">
        Account value
      </p>
      <p className="mt-1 text-[40px] font-extrabold leading-none tracking-tight num md:text-5xl" aria-live="off">
        {fmtUsd(shown)}
      </p>
      <Delta from={first} to={shown} label={hover ? `at ${fmtTime(hover.t, range)}` : RANGE_LABEL[range]} />
      <div className="mt-4">
        <LineChart points={pts} range={range} height={260} label={`Account value, ${RANGE_LABEL[range]}`} format={(v) => fmtUsd(v)} onHover={setHoverIdx} />
      </div>
      <div className="mt-2 border-b border-tx-line">
        <RangePicker range={range} onChange={setRange} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          ["Buying power", fmtUsd(engine.buyingPower()), ""],
          ["Crypto holdings", fmtUsd(t.invested), ""],
          ["Unrealized P&L", fmtSignedUsd(t.unrealized), trendClass(t.unrealized)],
          ["Realized P&L", fmtSignedUsd(t.realized), trendClass(t.realized)],
        ].map(([k, v, c]) => (
          <div key={k} className="rounded-xl bg-tx-surface px-3 py-2.5">
            <dt className="text-xs font-semibold text-tx-muted">{k}</dt>
            <dd className={`mt-0.5 text-base font-bold num ${c}`}>{v}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function BookRow({ side, level, maxTotal }: { side: "bid" | "ask"; level: BookLevel; maxTotal: number }) {
  return (
    <tr className="relative text-xs">
      <td className={`relative py-0.5 pl-2 font-semibold ${side === "bid" ? "text-tx-up" : "text-tx-down"}`}>
        <span aria-hidden="true" className="absolute inset-y-0 right-0" style={{ width: `${Math.min(100, (level.total / maxTotal) * 100)}%`, background: side === "bid" ? "var(--tx-up-tint)" : "var(--tx-down-tint)", zIndex: 0 }} />
        <span className="relative">{fmtUsd(level.price, true)}</span>
      </td>
      <td className="relative py-0.5 pr-2 text-right">{fmtQty(level.size, 4)}</td>
    </tr>
  );
}

function OrderBookLadder({ symbol }: { symbol: Symbol }) {
  useMarket();
  const b = engine.book(symbol);
  const maxT = Math.max(b.bids[9]?.total ?? 1, b.asks[9]?.total ?? 1);
  return (
    <div className="tx-card overflow-hidden">
      <div className="flex items-center justify-between border-b border-tx-line px-3 py-2 text-xs font-semibold text-tx-muted">
        <span>Order book</span>
        <span>Size ({symbol})</span>
      </div>
      <table className="w-full">
        <caption className="sr-only">{symbol} order book, best 8 asks and bids</caption>
        <tbody>
          {b.asks
            .slice(0, 8)
            .reverse()
            .map((l) => (
              <BookRow key={"ask" + l.price} side="ask" level={l} maxTotal={maxT} />
            ))}
        </tbody>
      </table>
      <div className="border-y border-tx-line bg-tx-surface px-3 py-1.5 text-center text-sm font-bold num">{fmtUsd(engine.asset(symbol).price, true)}</div>
      <table className="w-full">
        <tbody>
          {b.bids.slice(0, 8).map((l) => (
            <BookRow key={"bid" + l.price} side="bid" level={l} maxTotal={maxT} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function AssetPanel({ symbol, onBack, onTrade }: { symbol: Symbol; onBack: () => void; onTrade: (s: Symbol, side: Side) => void }) {
  const m = useMarket();
  const [range, setRange] = useState<Range>("1D");
  const [view, setView] = useState<ChartView>("LINE");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const a = engine.asset(symbol);
  const pos = engine.position(symbol);
  const watched = m.watchlist.includes(symbol);
  const risk = m.risk[symbol];
  const pts = engine.series(symbol, range).map((p) => ({ t: p.t, v: p.p }));
  const hover = hoverIdx === null ? null : (pts[Math.min(hoverIdx, pts.length - 1)] ?? null);
  const shown = hover ? hover.v : a.price;
  const advanced = view !== "LINE";

  return (
    <section aria-labelledby="asset-h" id="portfolio" className="scroll-mt-20">
      <button type="button" onClick={onBack} className="mb-3 inline-flex items-center gap-1 text-sm font-semibold text-tx-muted hover:text-tx-ink">
        <Icon name="chevronLeft" size={16} /> Portfolio
      </button>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <CoinBadge symbol={a.symbol} color={a.color} size={44} />
          <div>
            <h1 id="asset-h" className="text-xl font-bold">
              {a.name} <span className="text-base font-semibold text-tx-muted">{a.symbol}</span>
            </h1>
            {risk.status === "KILLED" && (
              <span className="tx-badge mt-1 bg-tx-down-tint text-tx-down">
                <Icon name="alert" size={12} /> Trading halted: kill switch
              </span>
            )}
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" className="tx-btn" aria-pressed={watched} onClick={() => engine.toggleWatch(symbol)} aria-label={watched ? `Remove ${a.name} from watchlist` : `Add ${a.name} to watchlist`}>
            <Icon name="star" size={16} filled={watched} className={watched ? "text-tx-coral" : ""} />
            <span className="hidden sm:inline">{watched ? "Watching" : "Watch"}</span>
          </button>
          <button type="button" className="tx-btn tx-btn-up" onClick={() => onTrade(symbol, "BUY")}>
            Buy
          </button>
          <button type="button" className="tx-btn" onClick={() => onTrade(symbol, "SELL")} disabled={pos.qty <= 0}>
            Sell
          </button>
        </div>
      </div>

      <p className="mt-4 text-[40px] font-extrabold leading-none tracking-tight num md:text-5xl">{fmtUsd(shown, true)}</p>
      <Delta from={pts[0]?.v ?? a.price} to={shown} label={hover ? `at ${fmtTime(hover.t, range)}` : RANGE_LABEL[range]} />

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="tx-seg" role="group" aria-label="Chart style">
          <button type="button" aria-pressed={!advanced} onClick={() => setView("LINE")}>
            <span className="inline-flex items-center gap-1.5">
              <Icon name="lineChart" size={14} /> Simple
            </span>
          </button>
          <button type="button" aria-pressed={advanced} onClick={() => setView(view === "LINE" ? "CANDLES" : view)}>
            <span className="inline-flex items-center gap-1.5">
              <Icon name="candles" size={14} /> Advanced
            </span>
          </button>
        </div>
        {advanced && (
          <div className="tx-seg" role="group" aria-label="Advanced chart">
            <button type="button" aria-pressed={view === "CANDLES"} onClick={() => setView("CANDLES")}>
              Candles
            </button>
            <button type="button" aria-pressed={view === "DEPTH"} onClick={() => setView("DEPTH")}>
              Depth
            </button>
          </div>
        )}
      </div>

      <div className={`mt-3 grid gap-4 ${advanced ? "xl:grid-cols-[minmax(0,1fr)_240px]" : ""}`}>
        <div className="min-w-0">
          {view === "LINE" && <LineChart points={pts} range={range} label={`${a.name} price, ${RANGE_LABEL[range]}`} onHover={setHoverIdx} />}
          {view === "CANDLES" && <CandleChart candles={engine.candles(symbol, range)} range={range} label={`${a.name} candlesticks, ${RANGE_LABEL[range]}`} />}
          {view === "DEPTH" && <DepthChart book={engine.book(symbol)} symbol={symbol} />}
          {view !== "DEPTH" && (
            <div className="mt-2 border-b border-tx-line">
              <RangePicker range={range} onChange={setRange} />
            </div>
          )}
        </div>
        {advanced && (
          <div className="hidden xl:block">
            <OrderBookLadder symbol={symbol} />
          </div>
        )}
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
        <SignalCard symbol={symbol} onTrade={onTrade} showAsset={false} />
        <div className="tx-card p-4">
          <h2 className="text-base font-bold">Your position</h2>
          {pos.qty > 0 || pos.realized !== 0 ? (
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm num">
              <dt className="text-tx-muted">Quantity</dt>
              <dd className="text-right font-semibold">
                {fmtQty(pos.qty, 8)} {symbol}
              </dd>
              <dt className="text-tx-muted">Market value</dt>
              <dd className="text-right font-semibold">{fmtUsd(pos.value)}</dd>
              <dt className="text-tx-muted">Average cost</dt>
              <dd className="text-right font-semibold">{pos.qty ? fmtUsd(pos.avgCost, true) : "-"}</dd>
              <dt className="text-tx-muted">Unrealized P&amp;L</dt>
              <dd className={`text-right font-semibold ${trendClass(pos.unrealized)}`}>{fmtSignedUsd(pos.unrealized)}</dd>
              <dt className="text-tx-muted">Realized P&amp;L (FIFO)</dt>
              <dd className={`text-right font-semibold ${trendClass(pos.realized)}`}>{fmtSignedUsd(pos.realized)}</dd>
              <dt className="text-tx-muted">Open lots</dt>
              <dd className="text-right font-semibold">{pos.lots.length}</dd>
            </dl>
          ) : (
            <p className="mt-3 text-sm text-tx-muted">
              You do not own {a.name} yet.{" "}
              <button type="button" className="font-semibold text-tx-primary-ink underline" onClick={() => onTrade(symbol, "BUY")}>
                Buy your first {symbol}
              </button>
            </p>
          )}
        </div>
        <div className="tx-card p-4">
          <h2 className="text-base font-bold">Market stats</h2>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm num">
            <dt className="text-tx-muted">24h high</dt>
            <dd className="text-right font-semibold">{fmtUsd(a.high24h, true)}</dd>
            <dt className="text-tx-muted">24h low</dt>
            <dd className="text-right font-semibold">{fmtUsd(a.low24h, true)}</dd>
            <dt className="text-tx-muted">24h volume</dt>
            <dd className="text-right font-semibold">{fmtCompactUsd(a.volume24h)}</dd>
            <dt className="text-tx-muted">Market cap</dt>
            <dd className="text-right font-semibold">{fmtCompactUsd(a.price * a.circulatingSupply)}</dd>
            <dt className="text-tx-muted">Circulating supply</dt>
            <dd className="text-right font-semibold">{fmtQty(a.circulatingSupply / 1e6, 1)}M</dd>
            <dt className="text-tx-muted">Kill switch</dt>
            <dd className={`text-right font-semibold ${risk.status === "KILLED" ? "text-tx-down" : "text-tx-up"}`}>{risk.status}</dd>
          </dl>
        </div>
      </div>
    </section>
  );
}
