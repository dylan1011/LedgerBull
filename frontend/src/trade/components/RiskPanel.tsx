"use client";

import { useId, useState } from "react";
import { SYMBOLS, engine } from "../engine";
import { fmtDateTime, fmtPct, fmtQty, fmtSignedUsd, fmtUsd, trendClass } from "../format";
import type { Circuit, Symbol } from "../types";
import { useMarket } from "../useMarket";
import { CoinBadge, Icon } from "./Icon";

export function Holdings({ onSelect }: { onSelect: (s: Symbol) => void }) {
  useMarket();
  const t = engine.totals();
  const rows = SYMBOLS.map((s) => ({ s, a: engine.asset(s), p: engine.position(s) })).filter((r) => r.p.qty > 0);
  rows.sort((x, y) => y.p.value - x.p.value);
  return (
    <section aria-labelledby="hold-h" className="tx-card overflow-hidden">
      <div className="flex items-center justify-between px-5 pt-4">
        <h2 id="hold-h" className="text-lg font-bold">
          Holdings
        </h2>
        <span className="text-sm text-tx-muted num">{rows.length} assets</span>
      </div>
      {rows.length === 0 ? (
        <p className="px-5 py-8 text-center text-tx-muted">You hold no crypto yet. Pick an asset in Markets to buy.</p>
      ) : (
        <ul className="mt-2">
          {rows.map(({ s, a, p }) => {
            const pct = p.costBasis ? (p.unrealized / p.costBasis) * 100 : 0;
            const weight = t.equity ? (p.value / t.equity) * 100 : 0;
            return (
              <li key={s} className="border-t border-tx-line">
                <button type="button" onClick={() => onSelect(s)} className="tx-row flex w-full items-center gap-3 px-5 py-3 text-left">
                  <CoinBadge symbol={s} color={a.color} size={32} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{a.name}</span>
                    <span className="block text-xs text-tx-muted num">
                      {fmtQty(p.qty, 6)} {s} · avg {fmtUsd(p.avgCost, true)}
                    </span>
                    <span className="mt-1.5 block h-1 w-full max-w-[160px] overflow-hidden rounded-full bg-tx-surface2" aria-hidden="true">
                      <span className="block h-full rounded-full bg-tx-primary" style={{ width: `${Math.min(100, weight).toFixed(1)}%` }} />
                    </span>
                  </span>
                  <span className="text-right num">
                    <span className="block font-semibold">{fmtUsd(p.value)}</span>
                    <span className={`block text-xs font-semibold ${trendClass(p.unrealized)}`}>
                      {fmtSignedUsd(p.unrealized)} ({fmtPct(pct)})
                    </span>
                    <span className="block text-xs text-tx-muted">{weight.toFixed(1)}% of account</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function CircuitRow({ c, now }: { c: Circuit; now: number }) {
  const left = Math.max(0, Math.ceil((c.openUntil - now) / 1000));
  const badge = c.state === "CLOSED" ? "bg-tx-up-tint text-tx-up" : c.state === "OPEN" ? "bg-tx-down-tint text-tx-down" : "bg-tx-warn-tint text-tx-warn";
  return (
    <li className="flex items-center justify-between gap-3 py-2.5">
      <div>
        <p className="font-semibold">{c.label}</p>
        <p className="text-xs text-tx-muted num">
          {c.up ? "Up" : "Down"} · breaker <span className={`tx-badge ${badge}`}>{c.state.replace("_", " ")}</span>
          {c.state === "OPEN" && left > 0 ? ` · trial in ${left}s` : ""}
          {c.failures > 0 && c.state !== "CLOSED" ? ` · ${c.failures} failures` : ""}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={c.up}
        aria-label={`${c.label} running`}
        onClick={() => engine.setServiceUp(c.service, !c.up)}
        className={`relative h-7 w-12 shrink-0 rounded-full border-0 transition-colors ${c.up ? "bg-tx-up" : "bg-tx-down"}`}
      >
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${c.up ? "left-6" : "left-1"}`} />
      </button>
    </li>
  );
}

export function RiskPanel() {
  const m = useMarket();
  const [confirm, setConfirm] = useState<Symbol | null>(null);
  const [limit, setLimit] = useState(String(m.limits.maxLossPerSymbol));
  const [msg, setMsg] = useState("");
  const id = useId();
  const traded = SYMBOLS.filter((s) => m.positions[s].lots.length > 0 || m.positions[s].realizedPnl !== 0 || m.risk[s].status === "KILLED");
  const killed = SYMBOLS.filter((s) => m.risk[s].status === "KILLED").length;

  return (
    <section aria-labelledby="risk-h" id="risk" className="tx-card scroll-mt-20 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <h2 id="risk-h" className="flex items-center gap-2 text-lg font-bold">
          <Icon name="shield" size={18} /> Risk and system health
        </h2>
        <span className={`tx-badge ${killed ? "bg-tx-down-tint text-tx-down" : "bg-tx-up-tint text-tx-up"}`}>{killed ? `${killed} symbol${killed > 1 ? "s" : ""} halted` : "All symbols trading"}</span>
      </div>

      <div className="grid gap-6 p-5 lg:grid-cols-2">
        <div>
          <h3 className="text-sm font-bold">Kill switch by symbol</h3>
          <p className="mt-1 text-xs text-tx-muted">Trading on a symbol halts when its realized loss passes your limit. Only a reset turns it back on, and every reset is logged.</p>
          <form
            className="mt-3 flex items-end gap-2"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              const v = Number(limit);
              if (!(v > 0)) {
                setMsg("Enter a dollar amount above 0.");
                return;
              }
              engine.setLossLimit(v);
              setMsg(`Loss limit set to ${fmtUsd(v)} per symbol.`);
            }}
          >
            <div className="flex-1">
              <label htmlFor={id + "l"} className="mb-1 block text-xs font-semibold text-tx-muted">
                Max realized loss per symbol (USD)
              </label>
              <input id={id + "l"} type="number" min="1" step="1" value={limit} onChange={(e) => setLimit(e.target.value)} className="tx-input !min-h-10" aria-describedby={id + "m"} />
            </div>
            <button type="submit" className="tx-btn tx-btn-primary !min-h-10">
              Save
            </button>
          </form>
          <p id={id + "m"} className="mt-1 text-xs text-tx-muted" role="status">
            {msg}
          </p>
          <ul className="mt-2 divide-y divide-[var(--tx-border)]">
            {traded.map((s) => {
              const r = m.risk[s];
              const loss = Math.max(0, -m.positions[s].realizedPnl);
              const pct = Math.min(100, (loss / m.limits.maxLossPerSymbol) * 100);
              return (
                <li key={s} className="flex items-center gap-3 py-2.5">
                  <CoinBadge symbol={s} color={engine.asset(s).color} size={26} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className="font-semibold">{s}</span>
                      <span className={`tx-badge ${r.status === "KILLED" ? "bg-tx-down-tint text-tx-down" : "bg-tx-up-tint text-tx-up"}`}>{r.status}</span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-tx-surface2" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={`${s} realized loss used`}>
                      <div className="h-full rounded-full" style={{ width: `${pct}%`, background: pct > 80 ? "var(--tx-down)" : "var(--tx-coral)" }} />
                    </div>
                    <p className="mt-1 text-xs text-tx-muted num">
                      Realized {fmtSignedUsd(m.positions[s].realizedPnl)} · loss used {pct.toFixed(0)}%{r.trippedAt ? ` · tripped ${fmtDateTime(r.trippedAt)}` : ""}
                    </p>
                  </div>
                  {r.status === "KILLED" &&
                    (confirm === s ? (
                      <button
                        type="button"
                        className="tx-btn tx-btn-down !min-h-8 !px-3 text-xs"
                        onClick={() => {
                          engine.resetKillSwitch(s);
                          setConfirm(null);
                        }}
                      >
                        Confirm reset
                      </button>
                    ) : (
                      <button type="button" className="tx-btn !min-h-8 !px-3 text-xs" onClick={() => setConfirm(s)}>
                        Reset
                      </button>
                    ))}
                </li>
              );
            })}
            {traded.length === 0 && <li className="py-4 text-sm text-tx-muted">No trades yet, so no risk state to show.</li>}
          </ul>
        </div>

        <div>
          <h3 className="text-sm font-bold">Services and circuit breakers</h3>
          <p className="mt-1 text-xs text-tx-muted">Switch a service off, then place an order. After 3 failed calls the breaker opens and calls fail fast for 10 seconds. Orders never go through on missing data (fail-closed).</p>
          <ul className="mt-2 divide-y divide-[var(--tx-border)]">
            {m.circuits.map((c) => (
              <CircuitRow key={c.service} c={c} now={m.now} />
            ))}
          </ul>
          <h3 className="mt-5 text-sm font-bold">Risk audit trail</h3>
          {m.riskEvents.length === 0 ? (
            <p className="mt-2 text-sm text-tx-muted">No risk events. Loss breaches, kill switch trips and resets show here.</p>
          ) : (
            <ul className="mt-2 space-y-2 text-sm">
              {m.riskEvents.slice(0, 6).map((e) => (
                <li key={e.id} className="flex gap-2">
                  <span className={`tx-badge h-fit ${e.type === "KILL_RESET" ? "bg-tx-primary-tint text-tx-primary-ink" : "bg-tx-down-tint text-tx-down"}`}>{e.type.replace("_", " ")}</span>
                  <span>
                    {e.symbol}: {e.detail} <span className="block text-xs text-tx-muted num">{fmtDateTime(e.t)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
