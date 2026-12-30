"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CONVERT_FEE, MAKER_FEE, SYMBOLS, TAKER_FEE, engine } from "../engine";
import { fmtPct, fmtQty, fmtUsd, round8 } from "../format";
import type { OrderDraft, OrderType, PlaceResult, Quote, Side, Symbol } from "../types";
import { useMarket } from "../useMarket";
import { CoinBadge, Icon } from "./Icon";
import { SignalBadge } from "./SignalsPanel";

type Tab = Side | "CONVERT";
type Step = "EDIT" | "REVIEW" | "DONE";

function AssetSelect({ value, onChange, label, only }: { value: Symbol; onChange: (s: Symbol) => void; label: string; only?: Symbol[] }) {
  const m = useMarket();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const a = engine.asset(value);
  const list = m.assets.filter((x) => (!only || only.includes(x.symbol)) && (!q || (x.symbol + x.name).toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="relative" ref={box}>
      <span id={id} className="mb-1 block text-xs font-semibold text-tx-muted">
        {label}
      </span>
      <button type="button" aria-labelledby={id} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="tx-input flex items-center gap-2 text-left">
        <CoinBadge symbol={a.symbol} color={a.color} size={24} />
        <span className="flex-1 font-semibold">
          {a.name} <span className="text-tx-muted">{a.symbol}</span>
        </span>
        <span className="text-sm num text-tx-muted">{fmtUsd(a.price, true)}</span>
        <Icon name="chevronDown" size={16} />
      </button>
      {open && (
        <div className="tx-card absolute left-0 right-0 top-full z-30 mt-1 p-2" style={{ boxShadow: "var(--tx-shadow)" }}>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search assets" className="tx-input mb-1 !min-h-9" />
          <ul role="listbox" aria-labelledby={id} className="tx-scroll max-h-64 overflow-y-auto">
            {list.length === 0 && <li className="p-3 text-sm text-tx-muted">Nothing to pick here.</li>}
            {list.map((x) => (
              <li key={x.symbol} role="option" aria-selected={x.symbol === value}>
                <button
                  type="button"
                  className={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-tx-surface ${x.symbol === value ? "bg-tx-surface" : ""}`}
                  onClick={() => {
                    onChange(x.symbol);
                    setOpen(false);
                    setQ("");
                  }}
                >
                  <CoinBadge symbol={x.symbol} color={x.color} size={24} />
                  <span className="flex-1 text-sm font-semibold">
                    {x.name} <span className="text-tx-muted">{x.symbol}</span>
                  </span>
                  <span className="text-sm num">{fmtUsd(x.price, true)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Row({ k, v, strong = false, className = "" }: { k: string; v: string; strong?: boolean; className?: string }) {
  return (
    <div className="flex justify-between gap-3 py-1 text-sm">
      <span className="text-tx-muted">{k}</span>
      <span className={`num text-right ${strong ? "font-bold" : "font-semibold"} ${className}`}>{v}</span>
    </div>
  );
}

function Checks({ q }: { q: Quote }) {
  return (
    <details className="mt-3 rounded-xl border border-tx-line px-3 py-2 text-sm" open={!q.ok}>
      <summary className="cursor-pointer font-semibold">
        Pre-trade risk checks{" "}
        <span className={q.ok ? "text-tx-up" : "text-tx-down"}>
          {q.checks.filter((c) => c.ok).length}/{q.checks.length} passed
        </span>
      </summary>
      <ul className="mt-2 space-y-1">
        {q.checks.map((c) => (
          <li key={c.name} className="flex items-start gap-2">
            <span className={`mt-0.5 ${c.ok ? "text-tx-up" : "text-tx-down"}`}>
              <Icon name={c.ok ? "check" : "x"} size={14} />
            </span>
            <span>
              <span className="font-semibold">{c.name}</span> <span className="text-tx-muted">{c.detail}</span>
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function OrderWidget({ initialSymbol, initialSide, confirm = true }: { initialSymbol: Symbol; initialSide: Side; confirm?: boolean }) {
  const m = useMarket();
  const [tab, setTab] = useState<Tab>(initialSide);
  const [symbol, setSymbol] = useState<Symbol>(initialSymbol);
  const [type, setType] = useState<OrderType>("MARKET");
  const [mode, setMode] = useState<"USD" | "COIN">("USD");
  const [amount, setAmount] = useState("");
  const [limit, setLimit] = useState("");
  const [stop, setStop] = useState("");
  const [toSym, setToSym] = useState<Symbol>(initialSymbol === "ETH" ? "BTC" : "ETH");
  const [step, setStep] = useState<Step>("EDIT");
  const [touched, setTouched] = useState(false);
  const [result, setResult] = useState<PlaceResult | null>(null);
  const ids = { amount: useId(), limit: useId(), stop: useId() };

  const a = engine.asset(symbol);
  const side: Side = tab === "SELL" ? "SELL" : "BUY";
  const held = engine.position(symbol).qty;
  const available = engine.availableQty(symbol);
  const bp = engine.buyingPower();
  const owned = SYMBOLS.filter((s) => engine.position(s).qty > 0);
  const amt = Number(amount);
  const limitPx = Number(limit);
  const stopPx = Number(stop);
  const refPx = type === "LIMIT" && limitPx > 0 ? limitPx : type === "STOP" && stopPx > 0 ? stopPx : a.price;
  const feeRate = tab === "CONVERT" ? CONVERT_FEE : type === "LIMIT" && limitPx > 0 && (side === "BUY" ? limitPx < a.price : limitPx > a.price) ? MAKER_FEE : TAKER_FEE;
  const qty = amt > 0 ? round8(mode === "USD" ? amt / refPx : amt) : 0;

  const errors: Record<string, string> = {};
  if (!(amt > 0)) errors.amount = "Enter an amount above 0.";
  if (tab !== "CONVERT" && type === "LIMIT" && !(limitPx > 0)) errors.limit = "Enter a limit price.";
  if (tab !== "CONVERT" && type === "STOP" && !(stopPx > 0)) errors.stop = "Enter a stop price.";
  if (tab === "CONVERT" && toSym === symbol) errors.amount = "Pick two different assets.";
  const valid = Object.keys(errors).length === 0;

  const draft: OrderDraft = { symbol, side, type, qty, limitPrice: type === "LIMIT" ? limitPx : undefined, stopPrice: type === "STOP" ? stopPx : undefined };
  const quote = valid && tab !== "CONVERT" ? engine.quote(draft) : null;
  const convertGet = tab === "CONVERT" && qty > 0 ? round8((qty * a.price * (1 - CONVERT_FEE)) / engine.asset(toSym).price) : 0;
  const convertQuote = tab === "CONVERT" && valid ? engine.quote({ symbol, side: "SELL", type: "MARKET", qty }) : null;

  const switchTab = (t: Tab) => {
    setTab(t);
    setStep("EDIT");
    setResult(null);
    if (t === "CONVERT") {
      setType("MARKET");
      if (!owned.includes(symbol) && owned[0]) setSymbol(owned[0]);
    }
  };

  const setMax = () => {
    if (tab === "BUY") {
      const maxUsd = Math.floor((bp / (1 + feeRate)) * 100) / 100;
      setMode("USD");
      setAmount(String(Math.max(0, maxUsd)));
    } else {
      setMode("COIN");
      setAmount(String(available));
    }
  };

  const review = () => {
    setTouched(true);
    if (!valid) return;
    // With "Review every order" off in Profile, the order goes straight out.
    if (confirm) setStep("REVIEW");
    else submit();
  };

  const submit = () => {
    const r = tab === "CONVERT" ? engine.convert(symbol, toSym, qty) : engine.place(draft);
    setResult(r);
    setStep("DONE");
  };

  const reset = () => {
    setAmount("");
    setLimit("");
    setStop("");
    setTouched(false);
    setResult(null);
    setStep("EDIT");
  };

  const err = (k: string) => (touched && errors[k] ? errors[k] : "");
  const killed = m.risk[symbol].status === "KILLED";

  return (
    <section aria-labelledby="ticket-h" className="tx-card overflow-visible" id="trade">
      <h2 id="ticket-h" className="sr-only">
        Order ticket
      </h2>
      <div role="tablist" aria-label="Order side" className="flex gap-6 border-b border-tx-line px-5">
        {(["BUY", "SELL", "CONVERT"] as Tab[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className="tx-tab" onClick={() => switchTab(t)}>
            {t === "BUY" ? "Buy" : t === "SELL" ? "Sell" : "Convert"}
          </button>
        ))}
      </div>

      <div className="p-5">
        {step === "DONE" && result ? (
          <div role="status" className="text-center">
            <span className={`mx-auto grid h-12 w-12 place-items-center rounded-full ${result.ok ? "bg-tx-up-tint text-tx-up" : "bg-tx-down-tint text-tx-down"}`}>
              <Icon name={result.ok ? "check" : "x"} size={24} />
            </span>
            <p className="mt-3 text-lg font-bold">{result.ok ? (result.order?.status === "OPEN" ? "Order placed" : "Order filled") : "Order rejected"}</p>
            <p className="mt-1 text-sm text-tx-muted">{result.message}</p>
            {result.order && (
              <p className="mt-2 text-xs text-tx-muted num">
                {result.order.id} · {result.order.status}
              </p>
            )}
            <button type="button" className="tx-btn tx-btn-primary mt-5 w-full" onClick={reset}>
              New order
            </button>
          </div>
        ) : step === "REVIEW" ? (
          <div>
            <div className="tx-receipt">
              <p className="text-xs font-semibold uppercase tracking-wider text-tx-muted">Review order</p>
              {tab === "CONVERT" ? (
                <>
                  <p className="mt-1 text-lg font-bold num">
                    {fmtQty(qty, 8)} {symbol} → {fmtQty(convertGet, 8)} {toSym}
                  </p>
                  <hr className="tx-rule" />
                  <Row k="Rate" v={`1 ${symbol} = ${fmtQty(a.price / engine.asset(toSym).price, 8)} ${toSym}`} />
                  <Row k="Value" v={fmtUsd(qty * a.price)} />
                  <Row k={`Convert fee (${(CONVERT_FEE * 100).toFixed(2)}%)`} v={fmtUsd(qty * a.price * CONVERT_FEE)} />
                  <hr className="tx-rule" />
                  <Row k="You receive" v={`${fmtQty(convertGet, 8)} ${toSym}`} strong />
                </>
              ) : (
                quote && (
                  <>
                    <p className="mt-1 text-lg font-bold">
                      <span className={side === "BUY" ? "text-tx-up" : "text-tx-down"}>{side === "BUY" ? "Buy" : "Sell"}</span> {fmtQty(qty, 8)} {symbol}
                    </p>
                    <hr className="tx-rule" />
                    <Row k="Order type" v={type === "STOP" ? "Stop-loss" : type[0] + type.slice(1).toLowerCase()} />
                    <Row k={type === "MARKET" ? "Est. price" : type === "LIMIT" ? "Limit price" : "Stop price"} v={fmtUsd(quote.price, true)} />
                    <Row k="Est. value" v={fmtUsd(quote.notional)} />
                    <Row k={`${quote.feeRate === MAKER_FEE ? "Maker" : "Taker"} fee (${(quote.feeRate * 100).toFixed(2)}%)`} v={fmtUsd(quote.fee)} />
                    <hr className="tx-rule" />
                    <Row k={side === "BUY" ? "Est. total cost" : "Est. you receive"} v={fmtUsd(quote.total)} strong />
                  </>
                )
              )}
            </div>
            {quote && <Checks q={quote} />}
            {convertQuote && <Checks q={convertQuote} />}
            {((quote && !quote.ok) || (convertQuote && !convertQuote.ok)) && (
              <p className="mt-3 flex items-start gap-2 rounded-lg bg-tx-down-tint px-3 py-2 text-sm text-tx-down" role="alert">
                <Icon name="alert" size={16} className="mt-0.5 shrink-0" />
                The platform will reject this order (fail-closed). You can still send it to see the rejection.
              </p>
            )}
            <div className="mt-4 grid grid-cols-2 gap-2">
              <button type="button" className="tx-btn" onClick={() => setStep("EDIT")}>
                Edit
              </button>
              <button type="button" className={`tx-btn ${tab === "SELL" ? "tx-btn-down" : "tx-btn-primary"}`} onClick={submit}>
                {tab === "CONVERT" ? "Convert now" : `Place ${side === "BUY" ? "buy" : "sell"}`}
              </button>
            </div>
          </div>
        ) : (
          <form
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              review();
            }}
          >
            {tab === "CONVERT" ? (
              owned.length === 0 ? (
                <p className="text-sm text-tx-muted">You need some crypto to convert. Buy an asset first.</p>
              ) : (
                <div className="space-y-3">
                  <AssetSelect label="From" value={symbol} onChange={setSymbol} only={owned} />
                  <AssetSelect label="To" value={toSym} onChange={setToSym} only={SYMBOLS.filter((s) => s !== symbol)} />
                </div>
              )
            ) : (
              <>
                <AssetSelect label="Asset" value={symbol} onChange={setSymbol} />
                {m.signals[symbol] && (
                  <p className="mt-2 flex items-center gap-2 text-xs text-tx-muted">
                    <Icon name="zap" size={12} className="shrink-0 text-tx-coral" /> <span className="shrink-0 whitespace-nowrap">AI signal</span> <SignalBadge signal={m.signals[symbol]} />
                    <span className="truncate">{m.signals[symbol].reasons[0]}</span>
                  </p>
                )}
                <div className="mt-4 tx-seg w-full" role="group" aria-label="Order type">
                  {(["MARKET", "LIMIT", "STOP"] as OrderType[]).map((t) => (
                    <button key={t} type="button" aria-pressed={type === t} className="flex-1" onClick={() => setType(t)}>
                      {t === "MARKET" ? "Market" : t === "LIMIT" ? "Limit" : "Stop-loss"}
                    </button>
                  ))}
                </div>
              </>
            )}

            {(tab !== "CONVERT" || owned.length > 0) && (
              <>
                <div className="mt-4">
                  <div className="mb-1 flex items-center justify-between">
                    <label htmlFor={ids.amount} className="text-xs font-semibold text-tx-muted">
                      Amount in {mode === "USD" ? "USD" : symbol}
                    </label>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-xs font-semibold text-tx-primary-ink"
                      onClick={() => {
                        const next = mode === "USD" ? "COIN" : "USD";
                        if (amt > 0) setAmount(next === "COIN" ? String(round8(amt / refPx)) : String(Math.round(amt * refPx * 100) / 100));
                        setMode(next);
                      }}
                      aria-label={`Enter amount in ${mode === "USD" ? symbol : "US dollars"} instead`}
                    >
                      <Icon name="arrowUpDown" size={12} /> {mode === "USD" ? symbol : "USD"}
                    </button>
                  </div>
                  <div className="relative">
                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-muted">{mode === "USD" ? "$" : ""}</span>
                    <input
                      id={ids.amount}
                      type="number"
                      inputMode="decimal"
                      min="0"
                      step="any"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                      placeholder="0"
                      className={`tx-input !min-h-14 pr-24 text-2xl font-bold ${mode === "USD" ? "pl-7" : ""}`}
                      aria-invalid={!!err("amount")}
                      aria-describedby={`${ids.amount}-h ${ids.amount}-e`}
                    />
                    <button type="button" onClick={setMax} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full bg-tx-primary-tint px-3 py-1 text-xs font-bold text-tx-primary-ink">
                      Max
                    </button>
                  </div>
                  <p id={`${ids.amount}-h`} className="mt-1 text-xs text-tx-muted num">
                    {qty > 0 ? (mode === "USD" ? `≈ ${fmtQty(qty, 8)} ${symbol}` : `≈ ${fmtUsd(qty * refPx)}`) : "\u00a0"}
                  </p>
                  <p id={`${ids.amount}-e`} className="text-xs font-semibold text-tx-down">
                    {err("amount")}
                  </p>
                </div>

                {tab !== "CONVERT" && type === "LIMIT" && (
                  <div className="mt-2">
                    <div className="mb-1 flex items-center justify-between">
                      <label htmlFor={ids.limit} className="text-xs font-semibold text-tx-muted">
                        Limit price (USD)
                      </label>
                      <button type="button" className="text-xs font-semibold text-tx-primary-ink" onClick={() => setLimit(String(a.price))}>
                        Use market
                      </button>
                    </div>
                    <input id={ids.limit} type="number" inputMode="decimal" step="any" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder={String(a.price)} className="tx-input" aria-invalid={!!err("limit")} aria-describedby={`${ids.limit}-e`} />
                    <p id={`${ids.limit}-e`} className="mt-1 text-xs font-semibold text-tx-down">
                      {err("limit") || (limitPx > 0 ? <span className="font-medium text-tx-muted">{fmtPct(((limitPx - a.price) / a.price) * 100)} vs market</span> : "")}
                    </p>
                  </div>
                )}
                {tab !== "CONVERT" && type === "STOP" && (
                  <div className="mt-2">
                    <label htmlFor={ids.stop} className="mb-1 block text-xs font-semibold text-tx-muted">
                      Stop price (USD), {side === "SELL" ? "sells" : "buys"} at market when reached
                    </label>
                    <input id={ids.stop} type="number" inputMode="decimal" step="any" value={stop} onChange={(e) => setStop(e.target.value)} placeholder={String(Math.round(a.price * 0.97 * 100) / 100)} className="tx-input" aria-invalid={!!err("stop")} aria-describedby={`${ids.stop}-e`} />
                    <p id={`${ids.stop}-e`} className="mt-1 text-xs font-semibold text-tx-down">
                      {err("stop") || (stopPx > 0 ? <span className="font-medium text-tx-muted">{fmtPct(((stopPx - a.price) / a.price) * 100)} vs market</span> : "")}
                    </p>
                  </div>
                )}

                <div className="mt-3 rounded-xl bg-tx-surface px-3 py-2">
                  {tab === "CONVERT" ? (
                    <>
                      <Row k="You receive" v={`${fmtQty(convertGet, 8)} ${toSym}`} />
                      <Row k={`Fee (${(CONVERT_FEE * 100).toFixed(2)}%)`} v={fmtUsd(qty * a.price * CONVERT_FEE)} />
                      <Row k={`Available ${symbol}`} v={fmtQty(available, 8)} />
                    </>
                  ) : (
                    <>
                      <Row k={side === "BUY" ? "Buying power" : `Available ${symbol}`} v={side === "BUY" ? fmtUsd(bp) : `${fmtQty(available, 8)} of ${fmtQty(held, 8)}`} />
                      <Row k={`Est. fee (${(feeRate * 100).toFixed(2)}% ${feeRate === MAKER_FEE ? "maker" : "taker"})`} v={fmtUsd(qty * refPx * feeRate)} />
                      <Row k={side === "BUY" ? "Est. total" : "Est. proceeds"} v={fmtUsd(qty * refPx * (side === "BUY" ? 1 + feeRate : 1 - feeRate))} strong />
                    </>
                  )}
                </div>

                {killed && (
                  <p className="mt-3 flex items-start gap-2 rounded-lg bg-tx-down-tint px-3 py-2 text-sm text-tx-down" role="alert">
                    <Icon name="shield" size={16} className="mt-0.5 shrink-0" /> {symbol} is halted by the kill switch. Reset it in Risk.
                  </p>
                )}

                <button type="submit" className={`tx-btn mt-4 w-full !min-h-12 ${tab === "SELL" ? "tx-btn-down" : "tx-btn-primary"}`}>
                  {confirm ? "Review" : "Place"} {tab === "CONVERT" ? "convert" : side === "BUY" ? "buy" : "sell"}
                </button>
                <p className="mt-2 text-center text-xs text-tx-muted">Paper trading. Prices are simulated. Fees: taker {(TAKER_FEE * 100).toFixed(1)}%, maker {(MAKER_FEE * 100).toFixed(1)}%.</p>
              </>
            )}
          </form>
        )}
      </div>
    </section>
  );
}
