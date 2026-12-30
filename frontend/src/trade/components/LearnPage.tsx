"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { CONVERT_FEE, MAKER_FEE, TAKER_FEE } from "../engine";
import { CoinBadge, Icon, type IconName } from "./Icon";
import { SignalGauge } from "./SignalsPanel";

const TOC = [
  { id: "learn-start", label: "Your first trade" },
  { id: "learn-orders", label: "Order types" },
  { id: "learn-charts", label: "Reading charts" },
  { id: "learn-signals", label: "AI signals" },
  { id: "learn-safety", label: "Safety net" },
  { id: "learn-features", label: "All features" },
  { id: "learn-fees", label: "Fees" },
  { id: "learn-glossary", label: "Glossary" },
  { id: "learn-faq", label: "FAQ" },
  { id: "learn-keys", label: "Shortcuts" },
];

/** Advances 0..n-1 every `ms`, unless paused. */
function useCycle(n: number, ms: number, paused = false): [number, (i: number) => void] {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (paused) return;
    const t = setInterval(() => setI((v) => (v + 1) % n), ms);
    return () => clearInterval(t);
  }, [n, ms, paused]);
  return [i, setI];
}

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={id + "-h"} className="scroll-mt-24">
      <h2 id={id + "-h"} className="text-2xl font-bold">
        {title}
      </h2>
      {intro && <p className="mt-2 max-w-[70ch] text-tx-muted">{intro}</p>}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/* ---------- 1. First trade, animated ---------- */

const STEPS = [
  { title: "Pick an asset", body: "Click a row in Markets, or press ⌘K and type a name. The order ticket on the right follows your pick." },
  { title: "Enter an amount", body: "Type dollars, or tap the switch to enter coins. Max fills in all your buying power." },
  { title: "Review the checks", body: "The receipt shows price, fee and total, and every risk check the platform runs before your order is sent." },
  { title: "Track it", body: "Market orders fill right away. Limit and stop orders wait in Activity until the price reaches them." },
];

function MockTicket({ step }: { step: number }) {
  return (
    <div className="tx-card relative mx-auto w-full max-w-[300px] overflow-hidden p-4" aria-hidden="true">
      <div className="mb-3 flex gap-4 border-b border-tx-line pb-2 text-sm font-semibold">
        <span className="relative">
          Buy
          <span className="absolute -bottom-2 left-0 right-0 h-1.5 border-y-2 border-tx-coral" />
        </span>
        <span className="text-tx-muted">Sell</span>
        <span className="text-tx-muted">Convert</span>
      </div>
      <div key={step} className="lr-fade">
        {step === 0 && (
          <div className="space-y-2">
            {[
              ["BTC", "Bitcoin", "#E8930C"],
              ["ETH", "Ether", "#5B6CD9"],
              ["SOL", "Solana", "#8E44D9"],
            ].map(([s, n, c], i) => (
              <div key={s} className={`flex items-center gap-2 rounded-lg px-2 py-2 text-sm ${i === 0 ? "bg-tx-primary-tint ring-2 ring-[var(--tx-primary-ink)]" : "bg-tx-surface"}`}>
                <CoinBadge symbol={s} color={c} size={22} />
                <span className="font-semibold">{n}</span>
                {i === 0 && <Icon name="check" size={14} className="ml-auto text-tx-primary-ink" />}
              </div>
            ))}
          </div>
        )}
        {step === 1 && (
          <div>
            <p className="text-xs font-semibold text-tx-muted">Amount in USD</p>
            <p className="mt-1 rounded-lg bg-tx-surface px-3 py-3 text-2xl font-bold num">
              $<span className="lr-type">500.00</span>
              <span className="lr-pulse">|</span>
            </p>
            <p className="mt-2 text-xs text-tx-muted num">≈ 0.0053 BTC · fee $3.00</p>
          </div>
        )}
        {step === 2 && (
          <div className="tx-receipt !mb-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-tx-muted">Review order</p>
            <ul className="lr-stagger mt-2 space-y-1 text-xs">
              {["Rate limit", "Fresh market price", "Position data", "Kill switch", "Buying power", "Matching engine"].map((c, i) => (
                <li key={c} className="flex items-center gap-1.5" style={{ "--i": i } as CSSProperties}>
                  <Icon name="check" size={12} className="text-tx-up" /> {c}
                </li>
              ))}
            </ul>
          </div>
        )}
        {step === 3 && (
          <div className="space-y-2">
            <div className="flex items-center gap-2 rounded-lg bg-tx-up-tint px-3 py-2 text-sm font-semibold text-tx-up">
              <Icon name="check" size={16} /> Buy 0.0053 BTC filled
            </div>
            <div className="flex items-center justify-between rounded-lg bg-tx-surface px-3 py-2 text-xs">
              <span>Limit buy 0.02 BTC</span>
              <span className="tx-badge bg-tx-primary-tint text-tx-primary-ink">Open</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FirstTrade() {
  const [paused, setPaused] = useState(false);
  const [step, setStep] = useCycle(STEPS.length, 3500, paused);
  return (
    <div className="grid items-center gap-6 md:grid-cols-[minmax(0,1fr)_320px]">
      <ol className="space-y-2">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <button
              type="button"
              onClick={() => {
                setStep(i);
                setPaused(true);
              }}
              aria-current={i === step ? "step" : undefined}
              className={`flex w-full gap-3 rounded-xl p-3 text-left transition-colors ${i === step ? "bg-tx-surface" : "hover:bg-tx-surface"}`}
            >
              <span className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-sm font-bold ${i === step ? "bg-tx-primary text-white" : i < step ? "bg-tx-up-tint text-tx-up" : "bg-tx-surface2 text-tx-muted"}`}>{i < step ? <Icon name="check" size={14} /> : i + 1}</span>
              <span>
                <span className="block font-semibold">{s.title}</span>
                <span className="block text-sm text-tx-muted">{s.body}</span>
              </span>
            </button>
          </li>
        ))}
        <li>
          <button type="button" className="tx-btn mt-1 !min-h-9 text-sm" onClick={() => setPaused((p) => !p)}>
            <Icon name={paused ? "play" : "pause"} size={14} /> {paused ? "Play steps" : "Pause"}
          </button>
        </li>
      </ol>
      <MockTicket step={step} />
    </div>
  );
}

/* ---------- 2. Order types, animated ---------- */

function OrderCard({ title, icon, body, children }: { title: string; icon: IconName; body: string; children: ReactNode }) {
  return (
    <article className="tx-card p-4">
      <h3 className="flex items-center gap-2 font-bold">
        <Icon name={icon} size={16} /> {title}
      </h3>
      <div className="mt-3 rounded-xl bg-tx-surface p-2">{children}</div>
      <p className="mt-3 text-sm text-tx-muted">{body}</p>
    </article>
  );
}

function OrderTypes() {
  return (
    <div className="grid gap-4 md:grid-cols-3">
      <OrderCard title="Market" icon="zap" body="Buys or sells now at the best price on the book. Fast, but the price can move a little between the quote and the fill (slippage). Taker fee.">
        <svg viewBox="0 0 220 110" className="w-full" role="img" aria-label="Market order fills right away at the current price">
          <path className="lr-draw" d="M5 70 C 30 60, 45 75, 70 62 S 110 40, 135 52 S 180 30, 215 38" fill="none" stroke="var(--tx-up)" strokeWidth="2.5" />
          <g className="lr-pop lr-pop-now">
            <circle cx="20" cy="66" r="7" fill="var(--tx-primary)" />
            <text x="32" y="96" fontSize="11" fill="var(--tx-text)" fontWeight="700">
              Filled right away
            </text>
          </g>
        </svg>
      </OrderCard>
      <OrderCard title="Limit" icon="lineChart" body="You set the most you will pay (or the least you will take). It waits on the book and fills only at your price or better. Maker fee when it rests.">
        <svg viewBox="0 0 220 110" className="w-full" role="img" aria-label="Limit order waits until the price drops to the limit line, then fills">
          <line x1="0" x2="220" y1="78" y2="78" stroke="var(--tx-primary-ink)" strokeDasharray="5 4" strokeWidth="1.5" />
          <text x="4" y="92" fontSize="10" fill="var(--tx-primary-ink)" fontWeight="700">
            your limit
          </text>
          <path className="lr-draw" d="M5 30 C 30 38, 50 26, 70 44 S 105 60, 125 78 S 170 70, 215 50" fill="none" stroke="var(--tx-text)" strokeWidth="2.5" />
          <g className="lr-pop">
            <circle cx="125" cy="78" r="7" fill="var(--tx-up)" />
            <text x="138" y="100" fontSize="11" fill="var(--tx-up)" fontWeight="700">
              Filled at your price
            </text>
          </g>
        </svg>
      </OrderCard>
      <OrderCard title="Stop-loss" icon="shield" body="A safety exit. When the price falls to your stop, it sends a market sell, so a loss stays small. A buy stop works the same way on the way up.">
        <svg viewBox="0 0 220 110" className="w-full" role="img" aria-label="Stop-loss sells when the price falls through the stop line">
          <line x1="0" x2="220" y1="70" y2="70" stroke="var(--tx-down)" strokeDasharray="5 4" strokeWidth="1.5" />
          <text x="4" y="64" fontSize="10" fill="var(--tx-down)" fontWeight="700">
            your stop
          </text>
          <path className="lr-draw" d="M5 22 C 35 18, 55 30, 80 34 S 120 46, 150 70 S 190 92, 215 100" fill="none" stroke="var(--tx-text)" strokeWidth="2.5" />
          <g className="lr-pop lr-pop-late">
            <circle cx="150" cy="70" r="7" fill="var(--tx-down)" />
            <text x="96" y="100" fontSize="11" fill="var(--tx-down)" fontWeight="700">
              Sell triggered
            </text>
          </g>
        </svg>
      </OrderCard>
    </div>
  );
}

/* ---------- 3. Charts ---------- */

function Charts() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <article className="tx-card p-4">
        <h3 className="font-bold">A candlestick, piece by piece</h3>
        <svg viewBox="0 0 300 160" className="mt-3 w-full" role="img" aria-label="Candle: the body runs from open to close, the thin lines show high and low">
          <line x1="70" x2="70" y1="18" y2="142" stroke="var(--tx-up)" strokeWidth="2" />
          <rect x="52" y="45" width="36" height="70" rx="3" fill="var(--tx-up)">
            <animate attributeName="height" values="4;70;70" dur="4s" repeatCount="indefinite" />
            <animate attributeName="y" values="111;45;45" dur="4s" repeatCount="indefinite" />
          </rect>
          {[
            [18, "High: top price"],
            [45, "Close: last price (green = rose)"],
            [115, "Open: first price"],
            [142, "Low: bottom price"],
          ].map(([y, t]) => (
            <g key={t as string}>
              <line x1="92" x2="112" y1={y as number} y2={y as number} stroke="var(--tx-muted)" />
              <text x="116" y={(y as number) + 4} fontSize="11" fill="var(--tx-text)">
                {t}
              </text>
            </g>
          ))}
        </svg>
        <p className="mt-2 text-sm text-tx-muted">Open the Advanced chart on any asset to see candles. A red body means the price fell in that period. Volume bars sit under the candles.</p>
      </article>
      <article className="tx-card p-4">
        <h3 className="font-bold">The depth chart and the order book</h3>
        <svg viewBox="0 0 260 140" className="mt-3 w-full" role="img" aria-label="Depth chart: buyers on the left in green, sellers on the right in red, the gap in the middle is the spread">
          <path d="M130 120 L118 120 L118 100 L100 100 L100 80 L80 80 L80 58 L50 58 L50 36 L10 36 L10 120 Z" fill="var(--tx-up)" fillOpacity="0.18" stroke="var(--tx-up)" strokeWidth="1.5" />
          <path d="M136 120 L148 120 L148 96 L166 96 L166 74 L190 74 L190 52 L220 52 L220 30 L252 30 L252 120 Z" fill="var(--tx-down)" fillOpacity="0.18" stroke="var(--tx-down)" strokeWidth="1.5" />
          <line x1="133" x2="133" y1="10" y2="124" stroke="var(--tx-muted)" strokeDasharray="3 3" className="lr-pulse" />
          <text x="133" y="136" fontSize="10" textAnchor="middle" fill="var(--tx-muted)">
            spread
          </text>
          <text x="40" y="132" fontSize="11" fill="var(--tx-up)" fontWeight="700">
            Bids (buyers)
          </text>
          <text x="180" y="132" fontSize="11" fill="var(--tx-down)" fontWeight="700">
            Asks (sellers)
          </text>
        </svg>
        <p className="mt-2 text-sm text-tx-muted">The higher a side climbs, the more coins are waiting there. A small spread means you lose little to the gap between buy and sell prices.</p>
      </article>
    </div>
  );
}

/* ---------- 4. AI signals ---------- */

const DEMO_SIGNALS = [
  { score: 0.65, action: "BUY", text: "Short-term average is above the long-term one and the price rose in the last hour." },
  { score: 0.02, action: "HOLD", text: "The inputs disagree or are weak, so the model says wait." },
  { score: -0.6, action: "SELL", text: "Downtrend and a falling last hour; RSI shows no bounce yet." },
];

function Signals() {
  const [i] = useCycle(DEMO_SIGNALS.length, 2600);
  const d = DEMO_SIGNALS[i];
  return (
    <div className="grid items-center gap-6 md:grid-cols-[260px_minmax(0,1fr)]">
      <div className="tx-card flex flex-col items-center p-5" aria-live="polite">
        <SignalGauge score={d.score} size={180} />
        <p key={d.action} className={`lr-fade mt-1 text-3xl font-extrabold ${d.action === "BUY" ? "text-tx-up" : d.action === "SELL" ? "text-tx-down" : ""}`}>
          {d.action}
        </p>
        <p className="mt-1 text-center text-xs text-tx-muted">{d.text}</p>
      </div>
      <div>
        <ul className="grid gap-3 sm:grid-cols-3">
          {[
            ["Trend", "Is the short-term average price above or below the long-term one? Above points up."],
            ["Last hour", "How much the price moved in the past hour. A strong move adds weight."],
            ["RSI", "0 to 100. Above 70 it rose fast and may cool off; below 30 it fell fast and may bounce."],
          ].map(([k, v]) => (
            <li key={k} className="rounded-xl bg-tx-surface p-3">
              <p className="font-bold">{k}</p>
              <p className="mt-1 text-sm text-tx-muted">{v}</p>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm">
          The model mixes the three into one score from strong sell to strong buy. Confidence shows how much the inputs agree. A very unusual jump lowers confidence. You see the reasons on every signal card.
        </p>
        <p className="mt-2 flex items-start gap-2 rounded-lg bg-tx-warn-tint px-3 py-2 text-sm text-tx-warn">
          <Icon name="alert" size={16} className="mt-0.5 shrink-0" /> Signals come from past prices only. They are not financial advice, and they can be wrong. The strategy runner can act on them for you, inside the same risk limits.
        </p>
      </div>
    </div>
  );
}

/* ---------- 5. Safety net ---------- */

const CHECKS = ["Rate limit", "Fresh price", "Position data", "Kill switch", "Order size", "Order value", "Price check", "Buying power", "Matching engine"];
const CB_STATES = [
  { s: "CLOSED", t: "Working normally. Calls go through." },
  { s: "OPEN", t: "3 failures in a row. Calls fail fast for 10 seconds instead of waiting." },
  { s: "HALF_OPEN", t: "One trial call is let through. If it works, the breaker closes again." },
];

function Safety() {
  const [cb] = useCycle(CB_STATES.length, 2400);
  return (
    <div className="space-y-4">
      <article className="tx-card p-4">
        <h3 className="font-bold">Every order passes 9 checks before it reaches the matching engine</h3>
        <div className="relative mt-4 pb-2">
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-9">
            {CHECKS.map((c, i) => (
              <span key={c} className="lr-check rounded-lg px-2 py-2 text-center text-[11px] font-semibold" style={{ "--i": i } as CSSProperties}>
                {c}
              </span>
            ))}
          </div>
          <span className="lr-token absolute -bottom-2 hidden h-[18px] w-[18px] rounded-full bg-tx-primary sm:block" aria-hidden="true" />
        </div>
        <p className="mt-3 text-sm text-tx-muted">If any check fails, the order is rejected with the reason. If the platform cannot check something, like your position or a fresh price, it says no. It never assumes (fail-closed).</p>
      </article>
      <div className="grid gap-4 md:grid-cols-2">
        <article className="tx-card p-4">
          <h3 className="font-bold">Kill switch</h3>
          <div className="mt-4 flex items-center gap-4">
            <div className="flex-1">
              <p className="mb-1 text-xs text-tx-muted">Realized loss on a coin vs your limit</p>
              <div className="h-2.5 overflow-hidden rounded-full bg-tx-surface2">
                <div className="lr-fill h-full rounded-full" style={{ background: "linear-gradient(90deg, var(--tx-coral), var(--tx-down))" }} />
              </div>
            </div>
            <span className="lr-switch relative block h-7 w-12 rounded-full" aria-hidden="true">
              <span className="lr-knob absolute top-1 block h-5 w-5 rounded-full bg-white shadow" />
            </span>
          </div>
          <p className="mt-3 text-sm text-tx-muted">When losses on one coin pass the limit you set in Risk, new orders on that coin stop. Only a reset turns it back on, and every reset is logged.</p>
        </article>
        <article className="tx-card p-4">
          <h3 className="font-bold">Circuit breakers</h3>
          <div className="mt-4 flex items-center gap-2" aria-live="polite">
            {CB_STATES.map((x, i) => (
              <span key={x.s} className="flex items-center gap-2">
                <span className={`tx-badge transition-all ${i === cb ? (x.s === "CLOSED" ? "bg-tx-up-tint text-tx-up" : x.s === "OPEN" ? "bg-tx-down-tint text-tx-down" : "bg-tx-warn-tint text-tx-warn") : "bg-tx-surface2 text-tx-muted"} ${i === cb ? "scale-110" : ""}`}>{x.s.replace("_", " ")}</span>
                {i < CB_STATES.length - 1 && <span className="text-tx-muted">→</span>}
              </span>
            ))}
          </div>
          <p key={cb} className="lr-fade mt-3 text-sm">
            {CB_STATES[cb].t}
          </p>
          <p className="mt-2 text-sm text-tx-muted">Try it: in Risk, switch the position service off and place two or three orders.</p>
        </article>
      </div>
    </div>
  );
}

/* ---------- 6. Feature map ---------- */

const FEATURES: { icon: IconName; title: string; body: string; go: string }[] = [
  { icon: "wallet", title: "Portfolio", body: "Account value with a chart from 1 day to all time, holdings, and profit and loss.", go: "portfolio" },
  { icon: "lineChart", title: "Markets", body: "Live prices, 24h charts, market cap and AI signal for 10 coins. Star coins to watch them.", go: "markets" },
  { icon: "zap", title: "AI signals", body: "BUY, SELL or HOLD with confidence and reasons, plus a strategy runner that can trade for you.", go: "signals" },
  { icon: "arrowUpDown", title: "Order ticket", body: "Buy, sell or convert with market, limit and stop-loss orders, fees shown before you send.", go: "trade" },
  { icon: "repeat", title: "Activity", body: "Open orders, fills, recurring buys and a cash statement, with filters and CSV export.", go: "activity" },
  { icon: "shield", title: "Risk", body: "Kill switch per coin, loss limit, and switches to test what happens when a service fails.", go: "risk" },
  { icon: "search", title: "Search (⌘K)", body: "Jump to any coin or action from the keyboard.", go: "portfolio" },
  { icon: "user", title: "Profile", body: "Your details, order review and alert settings, password and sign-in history.", go: "profile" },
];

/* ---------- 7. Glossary and FAQ ---------- */

const GLOSSARY: [string, string][] = [
  ["Bid / ask", "The best price a buyer will pay (bid) and a seller will take (ask)."],
  ["Spread", "The gap between the bid and the ask. Smaller is cheaper to trade."],
  ["Market cap", "Price times the number of coins in circulation."],
  ["Unrealized P&L", "Profit or loss on coins you still hold, at today's price."],
  ["Realized P&L", "Profit or loss locked in when you sell."],
  ["FIFO lot", "Each buy is a lot. A sell uses up the oldest lot first, which decides your realized P&L."],
  ["Maker / taker", "A maker order rests on the book and adds liquidity (lower fee). A taker order fills right away (higher fee)."],
  ["Slippage", "The difference between the price you saw and the price you got."],
  ["Buying power", "Cash minus money held for your open buy orders."],
  ["Recurring buy", "Buys a fixed dollar amount on a schedule, so you do not have to time the market."],
  ["Convert", "Swap one coin for another in a single step."],
  ["Fail-closed", "When something cannot be checked, the answer is no."],
];

const FAQ: [string, string][] = [
  ["Is this real money?", "No. Prices are simulated and every account uses demo money. Nothing leaves your browser."],
  ["Why was my order rejected?", "The reason is on the order in Activity and in the message that popped up. Common ones: not enough buying power, price more than 5% from market, kill switch on, or a service is down."],
  ["What is the difference between limit and stop-loss?", "A limit waits for a better price. A stop-loss waits for a worse one, then sells to protect you."],
  ["Can I trust the AI signal?", "Use it as one input. It reads past prices only and can be wrong. Check the reasons on the card."],
  ["How do I turn off the review step?", "Profile → Trading preferences → Review every order."],
  ["Why can I not trade one coin?", "Its kill switch tripped because realized loss passed your limit. Reset it in Risk."],
  ["What fees do I pay?", "Market orders pay a 0.60% taker fee, resting limit orders 0.40% maker, and convert 0.50%. The order ticket shows the fee before you send. See Fees above."],
  ["How do I export my history?", "Activity → pick a tab → Export CSV."],
  ["Where is my data saved?", "In this browser only. Another browser or device will not see the same account."],
  ["What does the strategy runner do?", "It places market orders when a signal reaches your minimum confidence. It is long-only and capped per coin. Turn it off any time."],
  ["How do I log out?", "Open the account button at the top right, or the menu on a phone, and pick Log out."],
];

function Faq() {
  const [q, setQ] = useState("");
  const n = q.trim().toLowerCase();
  const items = FAQ.filter(([a, b]) => !n || (a + " " + b).toLowerCase().includes(n));
  return (
    <div>
      <div className="relative max-w-md">
        <Icon name="search" size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-muted" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search questions, like “rejected” or “fee”" aria-label="Search questions" className="tx-input pl-9" />
      </div>
      <p className="mt-2 text-xs text-tx-muted" role="status">
        {items.length} of {FAQ.length} answers
      </p>
      <div className="mt-3 divide-y divide-[var(--tx-border)] rounded-2xl border border-tx-line">
        {items.map(([a, b]) => (
          <details key={a} className="group px-4 py-3">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-3 font-semibold">
              {a}
              <Icon name="chevronDown" size={16} className="shrink-0 transition-transform group-open:rotate-180" />
            </summary>
            <p className="lr-fade mt-2 text-sm text-tx-muted">{b}</p>
          </details>
        ))}
        {items.length === 0 && <p className="px-4 py-6 text-center text-sm text-tx-muted">No answers match. Try another word.</p>}
      </div>
    </div>
  );
}

/* ---------- Page ---------- */

export function LearnPage({ onStartTour, onGo }: { onStartTour: () => void; onGo: (section: string) => void }) {
  return (
    <div className="grid gap-10 lg:grid-cols-[200px_minmax(0,1fr)]">
      <nav aria-label="On this page" className="hidden lg:block">
        <div className="sticky top-24">
          <p className="mb-2 text-xs font-bold uppercase tracking-wider text-tx-muted">On this page</p>
          <ul className="space-y-1 border-l border-tx-line">
            {TOC.map((t) => (
              <li key={t.id}>
                <a href={`#${t.id}`} className="-ml-px block border-l-2 border-transparent px-3 py-1 text-sm text-tx-muted no-underline hover:border-tx-coral hover:text-tx-ink">
                  {t.label}
                </a>
              </li>
            ))}
          </ul>
        </div>
      </nav>

      <div className="min-w-0 space-y-14">
        <header className="tx-card relative overflow-hidden p-6 md:p-8">
          <p className="text-xs font-bold uppercase tracking-wider text-tx-muted">Learn and help</p>
          <h1 className="mt-2 text-3xl font-extrabold tracking-tight md:text-4xl">How to trade on LedgerBull</h1>
          <p className="mt-3 max-w-[60ch] text-tx-muted">A short, visual guide to placing orders, reading charts, using AI signals and the safety net that checks every trade. About 5 minutes.</p>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="tx-btn tx-btn-primary" onClick={onStartTour}>
              <Icon name="play" size={14} /> Start the guided tour
            </button>
            <a href="#learn-start" className="tx-btn no-underline">
              Read the guide
            </a>
          </div>
          <svg className="pointer-events-none absolute -right-6 -top-4 hidden w-64 opacity-60 md:block" viewBox="0 0 220 120" aria-hidden="true">
            <path className="lr-draw" d="M5 100 C 40 90, 60 96, 85 70 S 130 60, 150 40 S 190 30, 215 12" fill="none" stroke="var(--tx-coral)" strokeWidth="3" />
          </svg>
        </header>

        <Section id="learn-start" title="Your first trade in 4 steps" intro="Watch the steps play, or click one to stop on it.">
          <FirstTrade />
        </Section>

        <Section id="learn-orders" title="Order types" intro="Pick the order type in the ticket: Market, Limit or Stop-loss. Each picture loops to show when the order fills.">
          <OrderTypes />
        </Section>

        <Section id="learn-charts" title="Reading the charts" intro="Simple view is one line of price over time. Hover or use the arrow keys on it to read any point. Advanced view adds candles and depth.">
          <Charts />
        </Section>

        <Section id="learn-signals" title="How AI signals help you decide: buy, sell or hold" intro="Every coin gets a signal that updates with the price. The gauge below cycles through the three answers.">
          <Signals />
        </Section>

        <Section id="learn-safety" title="The safety net" intro="Three layers protect every account: checks before each order, a kill switch after losses, and circuit breakers when a service fails.">
          <Safety />
        </Section>

        <Section id="learn-features" title="Everything in the platform" intro="Click a card to jump straight to it.">
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {FEATURES.map((f) => (
              <button key={f.title} type="button" onClick={() => onGo(f.go)} className="tx-card group p-4 text-left transition-transform hover:-translate-y-0.5">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-tx-primary-tint text-tx-primary-ink">
                  <Icon name={f.icon} size={18} />
                </span>
                <span className="mt-3 block font-bold">{f.title}</span>
                <span className="mt-1 block text-sm text-tx-muted">{f.body}</span>
                <span className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-tx-primary-ink">Open →</span>
              </button>
            ))}
          </div>
        </Section>

        <Section id="learn-fees" title="Fees">
          <div className="tx-card overflow-hidden">
            <table className="w-full text-sm">
              <caption className="sr-only">Fees by order type</caption>
              <thead className="bg-tx-surface text-left text-xs text-tx-muted">
                <tr>
                  <th scope="col" className="px-4 py-2 font-semibold">
                    What
                  </th>
                  <th scope="col" className="px-4 py-2 font-semibold">
                    Fee
                  </th>
                  <th scope="col" className="px-4 py-2 font-semibold">
                    Example on $1,000
                  </th>
                </tr>
              </thead>
              <tbody>
                {[
                  ["Market order, or a limit that fills right away (taker)", TAKER_FEE],
                  ["Limit order that rests on the book, then fills (maker)", MAKER_FEE],
                  ["Convert one coin to another", CONVERT_FEE],
                  ["Stop-loss when it triggers (taker)", TAKER_FEE],
                ].map(([k, f]) => (
                  <tr key={k as string} className="border-t border-tx-line">
                    <td className="px-4 py-2.5">{k}</td>
                    <td className="px-4 py-2.5 font-semibold num">{((f as number) * 100).toFixed(2)}%</td>
                    <td className="px-4 py-2.5 num">${((f as number) * 1000).toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="learn-glossary" title="Glossary">
          <dl className="grid gap-3 sm:grid-cols-2">
            {GLOSSARY.map(([k, v]) => (
              <div key={k} className="rounded-xl bg-tx-surface p-3">
                <dt className="font-bold">{k}</dt>
                <dd className="mt-1 text-sm text-tx-muted">{v}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section id="learn-faq" title="Frequently asked questions">
          <Faq />
        </Section>

        <Section id="learn-keys" title="Keyboard shortcuts">
          <ul className="grid gap-2 sm:grid-cols-2">
            {[
              ["⌘K or Ctrl+K", "Open search"],
              ["/", "Open search when not typing"],
              ["↑ ↓ then Enter", "Move and pick in search"],
              ["← → on a chart", "Read prices point by point (Shift for bigger steps)"],
              ["Esc", "Close search, menus and the tour"],
              ["Tab", "Move between buttons and fields"],
            ].map(([k, v]) => (
              <li key={k} className="flex items-center justify-between gap-3 rounded-xl bg-tx-surface px-3 py-2 text-sm">
                <span>{v}</span>
                <kbd className="rounded border border-tx-line bg-tx-bg px-2 py-0.5 text-xs font-semibold">{k}</kbd>
              </li>
            ))}
          </ul>
        </Section>

        <div className="tx-card flex flex-wrap items-center justify-between gap-3 p-5">
          <p className="font-semibold">Ready to try it? The tour points at each part of the screen.</p>
          <button type="button" className="tx-btn tx-btn-primary" onClick={onStartTour}>
            <Icon name="play" size={14} /> Start the guided tour
          </button>
        </div>
      </div>
    </div>
  );
}
