"use client";

import { useId, useState } from "react";
import { SYMBOLS, engine } from "../engine";
import { fmtDateTime, fmtQty, fmtSignedUsd, fmtUsd, trendClass } from "../format";
import type { Frequency, Order, OrderStatus, Side, Symbol, Transaction } from "../types";
import { useMarket } from "../useMarket";
import { CoinBadge, Icon } from "./Icon";

type Tab = "OPEN" | "FILLED" | "ALL" | "RECURRING" | "STATEMENT";

const STATUS_STYLE: Record<OrderStatus, string> = {
  OPEN: "bg-tx-primary-tint text-tx-primary-ink",
  FILLED: "bg-tx-up-tint text-tx-up",
  CANCELLED: "bg-tx-surface2 text-tx-muted",
  REJECTED: "bg-tx-down-tint text-tx-down",
};

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`tx-badge ${STATUS_STYLE[status]}`}>{status[0] + status.slice(1).toLowerCase()}</span>;
}

function relTime(ms: number): string {
  if (ms <= 0) return "now";
  const s = Math.round(ms / 1000);
  if (s < 60) return `in ${s}s`;
  const mnt = Math.round(s / 60);
  if (mnt < 60) return `in ${mnt} min`;
  const h = Math.round(mnt / 60);
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

const csvCell = (v: string | number | undefined) => {
  const s = v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

interface HostDownloads {
  save(file: { filename: string; data: string }): Promise<unknown>;
}

/* Saves a CSV. Inside a host that offers a downloads capability (an embedded
   preview), use it; in a normal browser tab, a Blob link does the job. */
async function download(name: string, rows: (string | number | undefined)[][]): Promise<boolean> {
  const csv = rows.map((r) => r.map(csvCell).join(",")).join("\n");
  const host = (window as unknown as { claude?: { use?: (n: string) => Promise<unknown> } }).claude;
  if (host?.use) {
    try {
      const d = (await host.use("downloads")) as HostDownloads | null;
      if (d) {
        await d.save({ filename: name, data: csv });
        return true;
      }
    } catch {
      return false;
    }
  }
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

const orderCsv = (orders: Order[]) => [
  ["order_id", "created_at", "symbol", "side", "type", "qty", "limit_price", "stop_price", "fill_price", "fee", "status", "source", "reason"],
  ...orders.map((o) => [o.id, new Date(o.createdAt).toISOString(), o.symbol, o.side, o.type, o.qty, o.limitPrice, o.stopPrice, o.fillPrice, o.fee, o.status, o.source, o.reason]),
];

const txCsv = (txs: Transaction[]) => [
  ["id", "time", "kind", "symbol", "qty", "price", "amount", "balance", "detail"],
  ...txs.map((x) => [x.id, new Date(x.t).toISOString(), x.kind, x.symbol, x.qty, x.price, x.amount, x.balance, x.detail]),
];

function RecurringForm() {
  const [sym, setSym] = useState<Symbol>("BTC");
  const [usd, setUsd] = useState("25");
  const [freq, setFreq] = useState<Frequency>("WEEKLY");
  const [touched, setTouched] = useState(false);
  const id = useId();
  const v = Number(usd);
  const bad = !(v >= 1 && v <= 50_000);
  return (
    <form
      className="flex flex-wrap items-end gap-3 border-b border-tx-line px-5 py-4"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        setTouched(true);
        if (bad) return;
        engine.addRecurring(sym, v, freq);
        setTouched(false);
      }}
    >
      <div>
        <label htmlFor={id + "s"} className="mb-1 block text-xs font-semibold text-tx-muted">
          Asset
        </label>
        <select id={id + "s"} value={sym} onChange={(e) => setSym(e.target.value as Symbol)} className="tx-input !min-h-10 !w-32">
          {SYMBOLS.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={id + "u"} className="mb-1 block text-xs font-semibold text-tx-muted">
          Amount (USD)
        </label>
        <input id={id + "u"} type="number" min="1" step="1" inputMode="decimal" value={usd} onChange={(e) => setUsd(e.target.value)} className="tx-input !min-h-10 !w-32" aria-invalid={touched && bad} aria-describedby={id + "e"} />
      </div>
      <div>
        <label htmlFor={id + "f"} className="mb-1 block text-xs font-semibold text-tx-muted">
          Every
        </label>
        <select id={id + "f"} value={freq} onChange={(e) => setFreq(e.target.value as Frequency)} className="tx-input !min-h-10 !w-32">
          <option value="DAILY">Day</option>
          <option value="WEEKLY">Week</option>
          <option value="MONTHLY">Month</option>
        </select>
      </div>
      <button type="submit" className="tx-btn tx-btn-primary !min-h-10">
        <Icon name="plus" size={16} /> Add recurring buy
      </button>
      <p id={id + "e"} className="w-full text-xs font-semibold text-tx-down" role="alert">
        {touched && bad ? "Enter $1 to $50,000." : ""}
      </p>
    </form>
  );
}

export function ActivityLedger() {
  const m = useMarket();
  const [tab, setTab] = useState<Tab>("OPEN");
  const [sym, setSym] = useState<Symbol | "">("");
  const [side, setSide] = useState<Side | "">("");
  const [q, setQ] = useState("");
  const [limit, setLimit] = useState(25);
  const fid = useId();

  const counts = {
    OPEN: m.orders.filter((o) => o.status === "OPEN").length,
    FILLED: m.orders.filter((o) => o.status === "FILLED").length,
  };
  const needle = q.trim().toLowerCase();
  const orders = m.orders.filter(
    (o) =>
      (tab === "OPEN" ? o.status === "OPEN" : tab === "FILLED" ? o.status === "FILLED" : true) &&
      (!sym || o.symbol === sym) &&
      (!side || o.side === side) &&
      (!needle || o.id.toLowerCase().includes(needle) || (o.reason ?? "").toLowerCase().includes(needle) || o.source.toLowerCase().includes(needle)),
  );
  const txs = m.transactions.filter((x) => (!sym || x.symbol === sym) && (!needle || x.detail.toLowerCase().includes(needle) || x.kind.toLowerCase().includes(needle)));
  const isOrders = tab === "OPEN" || tab === "FILLED" || tab === "ALL";

  const exportCsv = async () => {
    const stamp = new Date().toISOString().slice(0, 10);
    const ok = isOrders
      ? await download(`ledgerbull-${tab.toLowerCase()}-orders-${stamp}.csv`, orderCsv(orders))
      : tab === "STATEMENT"
        ? await download(`ledgerbull-statement-${stamp}.csv`, txCsv(txs))
        : await download(`ledgerbull-recurring-${stamp}.csv`, [["id", "symbol", "usd", "frequency", "active", "next_run", "runs"], ...m.recurring.map((p) => [p.id, p.symbol, p.usd, p.frequency, String(p.active), new Date(p.nextRun).toISOString(), p.runs])]);
    engine.notify(ok ? "success" : "error", ok ? "CSV saved" : "CSV not saved", ok ? undefined : "The download was blocked or cancelled.");
  };

  const tabs: [Tab, string][] = [
    ["OPEN", `Open orders (${counts.OPEN})`],
    ["FILLED", "Filled"],
    ["ALL", "All orders"],
    ["RECURRING", `Recurring (${m.recurring.length})`],
    ["STATEMENT", "Statement"],
  ];

  return (
    <section aria-labelledby="act-h" id="activity" className="tx-card scroll-mt-20 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <h2 id="act-h" className="text-lg font-bold">
          Activity
        </h2>
        <button type="button" className="tx-btn !min-h-9 text-sm" onClick={exportCsv}>
          <Icon name="download" size={16} /> Export CSV
        </button>
      </div>
      <div role="tablist" aria-label="Activity" className="tx-scroll mt-1 flex gap-6 overflow-x-auto border-b border-tx-line px-5">
        {tabs.map(([k, l]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className="tx-tab text-sm"
            onClick={() => {
              setTab(k);
              setLimit(25);
            }}
          >
            {l}
          </button>
        ))}
      </div>

      {tab !== "RECURRING" && (
        <div className="flex flex-wrap gap-3 border-b border-tx-line px-5 py-3">
          <div>
            <label htmlFor={fid + "sym"} className="sr-only">
              Symbol
            </label>
            <select id={fid + "sym"} value={sym} onChange={(e) => setSym(e.target.value as Symbol | "")} className="tx-input !min-h-9 !w-36 text-sm">
              <option value="">All assets</option>
              {SYMBOLS.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </div>
          {isOrders && (
            <div>
              <label htmlFor={fid + "side"} className="sr-only">
                Side
              </label>
              <select id={fid + "side"} value={side} onChange={(e) => setSide(e.target.value as Side | "")} className="tx-input !min-h-9 !w-32 text-sm">
                <option value="">Buy and sell</option>
                <option value="BUY">Buy</option>
                <option value="SELL">Sell</option>
              </select>
            </div>
          )}
          <div className="min-w-[180px] flex-1">
            <label htmlFor={fid + "q"} className="sr-only">
              Search
            </label>
            <input id={fid + "q"} value={q} onChange={(e) => setQ(e.target.value)} placeholder={isOrders ? "Search order id, source or reason" : "Search details"} className="tx-input !min-h-9 text-sm" />
          </div>
        </div>
      )}

      {tab === "RECURRING" ? (
        <>
          <RecurringForm />
          {m.recurring.length === 0 ? (
            <p className="px-5 py-10 text-center text-tx-muted">No recurring buys yet. Add one above to buy on a schedule.</p>
          ) : (
            <ul>
              {m.recurring.map((p) => {
                const a = engine.asset(p.symbol);
                return (
                  <li key={p.id} className="flex flex-wrap items-center gap-3 border-b border-tx-line px-5 py-3 last:border-0">
                    <CoinBadge symbol={a.symbol} color={a.color} size={32} />
                    <div className="min-w-[160px] flex-1">
                      <p className="font-semibold">
                        {fmtUsd(p.usd)} of {a.name} every {p.frequency === "DAILY" ? "day" : p.frequency === "WEEKLY" ? "week" : "month"}
                      </p>
                      <p className="text-xs text-tx-muted num">
                        {p.active ? `Next buy ${relTime(p.nextRun - m.now)}` : "Paused"} · {p.runs} buys so far
                      </p>
                    </div>
                    <span className={`tx-badge ${p.active ? "bg-tx-up-tint text-tx-up" : "bg-tx-warn-tint text-tx-warn"}`}>{p.active ? "Active" : "Paused"}</span>
                    <div className="flex gap-1">
                      <button type="button" className="tx-btn !min-h-8 !px-3 text-xs" onClick={() => engine.runRecurringNow(p.id)} disabled={!p.active}>
                        Buy now
                      </button>
                      <button type="button" className="tx-btn !min-h-8 !px-2.5" onClick={() => engine.toggleRecurring(p.id)} aria-label={p.active ? "Pause" : "Resume"}>
                        <Icon name={p.active ? "pause" : "play"} size={14} />
                      </button>
                      <button type="button" className="tx-btn !min-h-8 !px-2.5" onClick={() => engine.removeRecurring(p.id)} aria-label="Delete recurring buy">
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : tab === "STATEMENT" ? (
        <div className="tx-scroll overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm">
            <caption className="sr-only">Cash statement, newest first</caption>
            <thead className="text-left text-xs text-tx-muted">
              <tr>
                <th scope="col" className="px-5 py-2 font-semibold">Time</th>
                <th scope="col" className="px-3 py-2 font-semibold">Type</th>
                <th scope="col" className="px-3 py-2 font-semibold">Detail</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Amount</th>
                <th scope="col" className="px-5 py-2 text-right font-semibold">Balance</th>
              </tr>
            </thead>
            <tbody>
              {txs.slice(0, limit).map((x) => (
                <tr key={x.id} className="tx-row border-t border-tx-line">
                  <td className="whitespace-nowrap px-5 py-2.5 text-tx-muted num">{fmtDateTime(x.t)}</td>
                  <td className="px-3 py-2.5 font-semibold">{x.kind}</td>
                  <td className="px-3 py-2.5">{x.detail}</td>
                  <td className={`px-3 py-2.5 text-right font-semibold num ${trendClass(x.amount)}`}>{fmtSignedUsd(x.amount)}</td>
                  <td className="px-5 py-2.5 text-right num">{fmtUsd(x.balance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {txs.length === 0 && <p className="px-5 py-10 text-center text-tx-muted">No statement lines match.</p>}
          {txs.length > limit && (
            <div className="p-3 text-center">
              <button type="button" className="tx-btn text-sm" onClick={() => setLimit((l) => l + 25)}>
                Show more ({txs.length - limit} left)
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="tx-scroll overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <caption className="sr-only">Orders, newest first</caption>
            <thead className="text-left text-xs text-tx-muted">
              <tr>
                <th scope="col" className="px-5 py-2 font-semibold">Asset</th>
                <th scope="col" className="px-3 py-2 font-semibold">Type</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Quantity</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Price</th>
                <th scope="col" className="px-3 py-2 font-semibold">Status</th>
                <th scope="col" className="px-3 py-2 font-semibold">Placed</th>
                <th scope="col" className="px-5 py-2">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {orders.slice(0, limit).map((o) => {
                const a = engine.asset(o.symbol);
                const px = o.fillPrice ?? o.limitPrice ?? o.stopPrice;
                return (
                  <tr key={o.id} className="tx-row border-t border-tx-line align-top">
                    <td className="px-5 py-2.5">
                      <div className="flex items-center gap-2.5">
                        <CoinBadge symbol={a.symbol} color={a.color} size={26} />
                        <div>
                          <p className="font-semibold">
                            <span className={o.side === "BUY" ? "text-tx-up" : "text-tx-down"}>{o.side === "BUY" ? "Buy" : "Sell"}</span> {o.symbol}
                          </p>
                          <p className="text-xs text-tx-muted num">{o.id}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {o.type === "STOP" ? "Stop-loss" : o.type[0] + o.type.slice(1).toLowerCase()}
                      {o.source !== "MANUAL" && (
                        <span className="tx-badge ml-1.5 bg-tx-surface2 text-tx-muted">
                          <Icon name={o.source === "RECURRING" ? "repeat" : o.source === "STRATEGY" ? "zap" : "convert"} size={11} />
                          {o.source[0] + o.source.slice(1).toLowerCase()}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right num">{fmtQty(o.qty, 8)}</td>
                    <td className="px-3 py-2.5 text-right num">
                      {px ? fmtUsd(px, true) : "Market"}
                      {o.fee > 0 && <span className="block text-xs text-tx-muted">fee {fmtUsd(o.fee)}</span>}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={o.status} />
                      {o.reason && <span className="mt-1 block max-w-[220px] text-xs text-tx-muted">{o.reason}</span>}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-tx-muted num">{fmtDateTime(o.createdAt)}</td>
                    <td className="px-5 py-2.5 text-right">
                      {o.status === "OPEN" && (
                        <button type="button" className="tx-btn !min-h-8 !px-3 text-xs" onClick={() => engine.cancel(o.id)} aria-label={`Cancel order ${o.id}`}>
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {orders.length === 0 && (
            <p className="px-5 py-10 text-center text-tx-muted">
              {tab === "OPEN" ? "No open orders. Limit and stop-loss orders wait here until they fill." : "No orders match these filters."}
            </p>
          )}
          {orders.length > limit && (
            <div className="p-3 text-center">
              <button type="button" className="tx-btn text-sm" onClick={() => setLimit((l) => l + 25)}>
                Show more ({orders.length - limit} left)
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
