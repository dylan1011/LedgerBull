"use client";

import { useState } from "react";
import { engine } from "../engine";
import { fmtCompactUsd, fmtPct, fmtUsd } from "../format";
import type { Asset, Side, Symbol } from "../types";
import { useMarket } from "../useMarket";
import { Sparkline } from "./Charts";
import { CoinBadge, Icon } from "./Icon";
import { SignalBadge } from "./SignalsPanel";

type SortKey = "name" | "price" | "change" | "cap" | "volume";
type Scope = "WATCH" | "ALL" | "MOVERS";

const change = (a: Asset) => ((a.price - a.open24h) / a.open24h) * 100;
const SORTERS: Record<SortKey, (a: Asset) => number | string> = {
  name: (a) => a.name,
  price: (a) => a.price,
  change,
  cap: (a) => a.price * a.circulatingSupply,
  volume: (a) => a.volume24h,
};

export function ChangeBadge({ value }: { value: number }) {
  const cls = value > 0 ? "bg-tx-up-tint text-tx-up" : value < 0 ? "bg-tx-down-tint text-tx-down" : "bg-tx-surface2 text-tx-muted";
  return <span className={`tx-badge num ${cls}`}>{fmtPct(value)}</span>;
}

export function Watchlist({ selected, onSelect, onTrade }: { selected: Symbol | null; onSelect: (s: Symbol) => void; onTrade: (s: Symbol, side: Side) => void }) {
  const m = useMarket();
  const [scope, setScope] = useState<Scope>("WATCH");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "cap", dir: -1 });
  const [q, setQ] = useState("");

  let rows = m.assets.filter((a) => (scope !== "WATCH" || m.watchlist.includes(a.symbol)) && (!q || (a.symbol + " " + a.name).toLowerCase().includes(q.toLowerCase())));
  if (scope === "MOVERS") rows = [...rows].sort((x, y) => Math.abs(change(y)) - Math.abs(change(x))).slice(0, 5);
  else
    rows = [...rows].sort((x, y) => {
      const a = SORTERS[sort.key](x);
      const b = SORTERS[sort.key](y);
      return (a < b ? -1 : a > b ? 1 : 0) * sort.dir;
    });

  const head = (key: SortKey, label: string, cls = "") => {
    const active = sort.key === key && scope !== "MOVERS";
    return (
      <th scope="col" className={`px-3 py-2 font-semibold ${cls}`} aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
        <button type="button" className="inline-flex items-center gap-1 hover:text-tx-ink" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "name" ? 1 : -1 }))}>
          {label}
          <Icon name="arrowUpDown" size={12} className={active ? "text-tx-ink" : "opacity-40"} />
        </button>
      </th>
    );
  };

  return (
    <section aria-labelledby="mk-h" id="markets" className="tx-card scroll-mt-20 overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <h2 id="mk-h" className="text-lg font-bold">
          Markets
        </h2>
        <div className="relative w-full sm:w-56">
          <Icon name="search" size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-tx-muted" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter assets" aria-label="Filter assets" className="tx-input !min-h-9 pl-8 text-sm" />
        </div>
      </div>
      <div role="tablist" aria-label="Asset list" className="mt-1 flex gap-6 border-b border-tx-line px-5">
        {(
          [
            ["WATCH", `Watchlist (${m.watchlist.length})`],
            ["ALL", "All assets"],
            ["MOVERS", "Top movers"],
          ] as [Scope, string][]
        ).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={scope === k} className="tx-tab text-sm" onClick={() => setScope(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="tx-scroll overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <caption className="sr-only">Crypto assets with live prices. Column headers sort the table.</caption>
          <thead className="text-left text-xs text-tx-muted">
            <tr>
              <th scope="col" className="w-10 px-3 py-2">
                <span className="sr-only">Watch</span>
              </th>
              {head("name", "Asset")}
              <th scope="col" className="hidden px-3 py-2 font-semibold md:table-cell">
                24h
              </th>
              {head("price", "Price", "text-right")}
              {head("change", "Change", "text-right")}
              <th scope="col" className="hidden px-3 py-2 font-semibold lg:table-cell">
                AI signal
              </th>
              {head("cap", "Market cap", "hidden text-right sm:table-cell")}
              {head("volume", "Volume", "hidden text-right xl:table-cell")}
              <th scope="col" className="px-3 py-2">
                <span className="sr-only">Trade</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={9} className="px-5 py-10 text-center text-tx-muted">
                  {scope === "WATCH" && !q ? "Your watchlist is empty. Star an asset under All assets to add it." : "No assets match this filter."}
                </td>
              </tr>
            )}
            {rows.map((a) => {
              const watched = m.watchlist.includes(a.symbol);
              const chg = change(a);
              const tickUp = a.price >= a.prevPrice;
              return (
                <tr key={a.symbol} className={`tx-row cursor-pointer border-t border-tx-line ${selected === a.symbol ? "bg-tx-surface" : ""}`} onClick={() => onSelect(a.symbol)}>
                  <td className="px-3 py-3">
                    <button
                      type="button"
                      aria-pressed={watched}
                      aria-label={watched ? `Remove ${a.name} from watchlist` : `Add ${a.name} to watchlist`}
                      className={`grid h-8 w-8 place-items-center rounded-full hover:bg-tx-surface2 ${watched ? "text-tx-coral" : "text-tx-muted"}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        engine.toggleWatch(a.symbol);
                      }}
                    >
                      <Icon name="star" size={16} filled={watched} />
                    </button>
                  </td>
                  <td className="px-3 py-3">
                    <button
                      type="button"
                      className="flex items-center gap-3 text-left"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(a.symbol);
                      }}
                    >
                      <CoinBadge symbol={a.symbol} color={a.color} size={32} />
                      <span>
                        <span className="block font-semibold">{a.name}</span>
                        <span className="block text-xs text-tx-muted">{a.symbol}</span>
                      </span>
                    </button>
                  </td>
                  <td className="hidden px-3 py-3 md:table-cell">
                    <Sparkline data={a.spark} label={`${a.name} last 24 hours, ${chg >= 0 ? "up" : "down"}`} />
                  </td>
                  <td className="px-3 py-3 text-right font-semibold num">
                    <span key={a.price} className={`rounded px-1 ${a.price === a.prevPrice ? "" : tickUp ? "tx-flash-up" : "tx-flash-down"}`}>
                      {fmtUsd(a.price, true)}
                    </span>
                  </td>
                  <td className="px-3 py-3 text-right">
                    <ChangeBadge value={chg} />
                  </td>
                  <td className="hidden px-3 py-3 lg:table-cell">
                    <SignalBadge signal={m.signals[a.symbol]} />
                  </td>
                  <td className="hidden px-3 py-3 text-right num sm:table-cell">{fmtCompactUsd(a.price * a.circulatingSupply)}</td>
                  <td className="hidden px-3 py-3 text-right num xl:table-cell">{fmtCompactUsd(a.volume24h)}</td>
                  <td className="px-3 py-3 text-right">
                    <button
                      type="button"
                      className="tx-btn !min-h-8 !px-3 text-xs"
                      onClick={(e) => {
                        e.stopPropagation();
                        onTrade(a.symbol, "BUY");
                      }}
                      aria-label={`Trade ${a.name}`}
                    >
                      Trade
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
