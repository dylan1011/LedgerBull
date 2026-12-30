"use client";

import { useId, useState } from "react";
import { engine } from "../engine";
import { fmtDateTime, fmtPct, fmtUsd } from "../format";
import type { Side, Signal, SignalAction, Symbol } from "../types";
import { useMarket } from "../useMarket";
import { CoinBadge, Icon } from "./Icon";

const ACTION_STYLE: Record<SignalAction, string> = {
  BUY: "bg-tx-up-tint text-tx-up",
  SELL: "bg-tx-down-tint text-tx-down",
  HOLD: "bg-tx-surface2 text-tx-muted",
};

export function SignalBadge({ signal, compact = false }: { signal?: Signal; compact?: boolean }) {
  if (!signal) return <span className="tx-skel inline-block h-5 w-14" />;
  return (
    <span className={`tx-badge num ${ACTION_STYLE[signal.action]}`} title={`AI signal: ${signal.action}, ${signal.confidence}% confidence`}>
      {signal.action}
      {!compact && <span className="font-semibold opacity-80">{signal.confidence}%</span>}
    </span>
  );
}

/** Half-circle gauge: left is sell, middle hold, right buy. */
export function SignalGauge({ score, size = 120 }: { score: number; size?: number }) {
  const angle = -90 + ((score + 1) / 2) * 180;
  const r = size / 2 - 8;
  const cx = size / 2;
  const cy = size / 2;
  const arc = (from: number, to: number) => {
    const a = ((from - 90) * Math.PI) / 180;
    const b = ((to - 90) * Math.PI) / 180;
    return `M${cx + r * Math.cos(a)},${cy + r * Math.sin(a)} A${r},${r} 0 0 1 ${cx + r * Math.cos(b)},${cy + r * Math.sin(b)}`;
  };
  return (
    <svg width={size} height={size / 2 + 12} viewBox={`0 0 ${size} ${size / 2 + 12}`} aria-hidden="true">
      <path d={arc(-90, -18)} stroke="var(--tx-down)" strokeWidth={8} fill="none" strokeLinecap="round" opacity={0.8} />
      <path d={arc(-14, 14)} stroke="var(--tx-muted)" strokeWidth={8} fill="none" strokeLinecap="round" opacity={0.5} />
      <path d={arc(18, 90)} stroke="var(--tx-up)" strokeWidth={8} fill="none" strokeLinecap="round" opacity={0.8} />
      <g style={{ transform: `rotate(${angle}deg)`, transformOrigin: `${cx}px ${cy}px`, transition: "transform 700ms cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
        <line x1={cx} y1={cy} x2={cx} y2={cy - r + 6} stroke="var(--tx-text)" strokeWidth={3} strokeLinecap="round" />
      </g>
      <circle cx={cx} cy={cy} r={5} fill="var(--tx-text)" />
    </svg>
  );
}

export function SignalCard({ symbol, onTrade, showAsset = true }: { symbol: Symbol; onTrade: (s: Symbol, side: Side) => void; showAsset?: boolean }) {
  const m = useMarket();
  const sig = m.signals[symbol];
  const a = engine.asset(symbol);
  const held = engine.position(symbol).qty > 0;
  if (!sig) return <div className="tx-skel h-48" />;
  return (
    <article className="tx-card flex flex-col p-4" aria-label={`${a.name} AI signal`}>
      <div className="flex items-center justify-between gap-2">
        {showAsset ? (
          <div className="flex items-center gap-2">
            <CoinBadge symbol={symbol} color={a.color} size={28} />
            <div>
              <p className="text-sm font-bold">{a.name}</p>
              <p className="text-xs text-tx-muted num">{fmtUsd(a.price, true)}</p>
            </div>
          </div>
        ) : (
          <p className="flex items-center gap-1.5 text-sm font-bold">
            <Icon name="zap" size={16} className="text-tx-coral" /> AI signal
          </p>
        )}
        <SignalBadge signal={sig} compact />
      </div>
      <div className="mt-2 flex items-end gap-3">
        <SignalGauge score={sig.score} size={110} />
        <div className="pb-2">
          <p className={`text-2xl font-extrabold ${sig.action === "BUY" ? "text-tx-up" : sig.action === "SELL" ? "text-tx-down" : "text-tx-ink"}`}>{sig.action}</p>
          <p className="text-xs text-tx-muted num">{sig.confidence}% confidence</p>
        </div>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-tx-surface2" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={sig.confidence} aria-label="Confidence">
        <div className="h-full rounded-full transition-all duration-700" style={{ width: `${sig.confidence}%`, background: sig.action === "BUY" ? "var(--tx-up)" : sig.action === "SELL" ? "var(--tx-down)" : "var(--tx-muted)" }} />
      </div>
      <ul className="mt-3 flex-1 space-y-1.5 text-xs">
        {sig.reasons.map((r) => (
          <li key={r} className="flex gap-1.5">
            <span aria-hidden="true" className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-tx-muted" />
            <span>{r}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-3 grid grid-cols-3 gap-2 text-center text-xs num">
        <div className="rounded-lg bg-tx-surface py-1.5">
          <dt className="text-tx-muted">Trend</dt>
          <dd className="font-bold">{fmtPct(sig.trendPct)}</dd>
        </div>
        <div className="rounded-lg bg-tx-surface py-1.5">
          <dt className="text-tx-muted">1h move</dt>
          <dd className="font-bold">{fmtPct(sig.momentumPct)}</dd>
        </div>
        <div className="rounded-lg bg-tx-surface py-1.5">
          <dt className="text-tx-muted">RSI</dt>
          <dd className="font-bold">{sig.rsi.toFixed(0)}</dd>
        </div>
      </dl>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button type="button" className="tx-btn !min-h-9 text-sm" onClick={() => onTrade(symbol, "BUY")}>
          Buy
        </button>
        <button type="button" className="tx-btn !min-h-9 text-sm" onClick={() => onTrade(symbol, "SELL")} disabled={!held}>
          Sell
        </button>
      </div>
    </article>
  );
}

function StrategyRunner() {
  const m = useMarket();
  const st = m.strategy;
  const id = useId();
  const [usd, setUsd] = useState(String(st.orderUsd));
  return (
    <div className="tx-card p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 text-base font-bold">
            <Icon name="repeat" size={16} /> Strategy runner
          </h3>
          <p className="mt-1 text-xs text-tx-muted">Turns strong signals into market orders for you. Long-only: it buys, and sells only what it holds. Every order passes the same risk checks as yours.</p>
        </div>
        <button type="button" role="switch" aria-checked={st.on} aria-label="Strategy runner" onClick={() => engine.setStrategy({ on: !st.on })} className={`relative h-7 w-12 shrink-0 rounded-full border-0 transition-colors ${st.on ? "bg-tx-primary" : "bg-tx-surface2"}`} style={st.on ? undefined : { boxShadow: "inset 0 0 0 1px var(--tx-border)" }}>
          <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${st.on ? "left-6" : "left-1"}`} />
        </button>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={id + "c"} className="mb-1 flex justify-between text-xs font-semibold text-tx-muted">
            <span>Minimum confidence</span>
            <span className="text-tx-ink num">{st.minConfidence}%</span>
          </label>
          <input id={id + "c"} type="range" min={55} max={95} step={1} value={st.minConfidence} onChange={(e) => engine.setStrategy({ minConfidence: Number(e.target.value) })} className="w-full accent-[var(--tx-primary)]" />
        </div>
        <form
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const v = Number(usd);
            if (v > 0) engine.setStrategy({ orderUsd: v });
          }}
        >
          <label htmlFor={id + "u"} className="mb-1 block text-xs font-semibold text-tx-muted">
            Order size (USD)
          </label>
          <div className="flex gap-2">
            <input id={id + "u"} type="number" min="10" step="10" value={usd} onChange={(e) => setUsd(e.target.value)} className="tx-input !min-h-9" />
            <button type="submit" className="tx-btn !min-h-9 text-sm">
              Set
            </button>
          </div>
        </form>
      </div>
      <label className="mt-3 flex items-center gap-2 text-sm">
        <input type="checkbox" checked={st.watchlistOnly} onChange={(e) => engine.setStrategy({ watchlistOnly: e.target.checked })} className="h-4 w-4 accent-[var(--tx-primary)]" />
        Only trade assets on my watchlist
      </label>
      <h4 className="mt-4 text-xs font-bold uppercase tracking-wider text-tx-muted">Runner log</h4>
      {st.log.length === 0 ? (
        <p className="mt-2 text-sm text-tx-muted">{st.on ? `Watching for signals at ${st.minConfidence}% or more…` : "Turn it on to let it trade. Orders it places show here and in Activity."}</p>
      ) : (
        <ul className="tx-scroll mt-2 max-h-40 space-y-1.5 overflow-y-auto text-xs">
          {st.log.map((l) => (
            <li key={l.t + l.symbol} className="flex gap-2">
              <span className={l.ok ? "text-tx-up" : "text-tx-down"} aria-hidden="true">
                ●
              </span>
              <span>
                {l.text} <span className="text-tx-muted num">{fmtDateTime(l.t)}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function SignalsPanel({ onTrade }: { onTrade: (s: Symbol, side: Side) => void }) {
  const m = useMarket();
  const [all, setAll] = useState(false);
  const list = (all ? m.assets.map((a) => a.symbol) : m.watchlist).filter((s) => m.signals[s]);
  const counts = { BUY: 0, SELL: 0, HOLD: 0 };
  for (const s of list) counts[m.signals[s].action] += 1;
  return (
    <section aria-labelledby="sig-h" id="signals" className="scroll-mt-20 space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="sig-h" className="flex items-center gap-2 text-lg font-bold">
            <Icon name="zap" size={18} className="text-tx-coral" /> AI signals
          </h2>
          <p className="mt-1 max-w-[70ch] text-sm text-tx-muted">The model reads recent prices for each asset and says BUY, SELL or HOLD with a confidence. It uses three inputs: trend, last-hour move and RSI. It is model output, not financial advice.</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-tx-muted num">
            <span className="text-tx-up">{counts.BUY} buy</span> · <span className="text-tx-down">{counts.SELL} sell</span> · {counts.HOLD} hold
          </span>
          <div className="tx-seg" role="group" aria-label="Which assets">
            <button type="button" aria-pressed={!all} onClick={() => setAll(false)}>
              Watchlist
            </button>
            <button type="button" aria-pressed={all} onClick={() => setAll(true)}>
              All
            </button>
          </div>
        </div>
      </div>
      {list.length === 0 ? (
        <p className="tx-card p-6 text-center text-sm text-tx-muted">Your watchlist is empty. Switch to All, or star assets in Markets.</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((s) => (
            <SignalCard key={s} symbol={s} onTrade={onTrade} />
          ))}
        </div>
      )}
      <StrategyRunner />
    </section>
  );
}
