"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { fmtPct, fmtUsd, trendClass } from "../format";
import type { Symbol } from "../types";
import { useMarket } from "../useMarket";
import { CoinBadge, Icon, type IconName } from "./Icon";

export interface PaletteAction {
  id: string;
  label: string;
  hint: string;
  icon: IconName;
  run: () => void;
}

interface Item {
  key: string;
  kind: "asset" | "action";
  label: string;
  sub: string;
  run: () => void;
  symbol?: Symbol;
  icon?: IconName;
}

export function CommandPalette({ open, onClose, onSelectAsset, onTrade, actions }: { open: boolean; onClose: () => void; onSelectAsset: (s: Symbol) => void; onTrade: (s: Symbol, side: "BUY" | "SELL") => void; actions: PaletteAction[] }) {
  if (!open) return null;
  return <PaletteBody onClose={onClose} onSelectAsset={onSelectAsset} onTrade={onTrade} actions={actions} />;
}

function PaletteBody({ onClose, onSelectAsset, onTrade, actions }: { onClose: () => void; onSelectAsset: (s: Symbol) => void; onTrade: (s: Symbol, side: "BUY" | "SELL") => void; actions: PaletteAction[] }) {
  const m = useMarket();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    inputRef.current?.focus();
    return () => prev?.focus?.();
  }, []);

  const items = useMemo<Item[]>(() => {
    const needle = q.trim().toLowerCase();
    const assets = m.assets
      .filter((a) => !needle || a.symbol.toLowerCase().includes(needle) || a.name.toLowerCase().includes(needle))
      .map<Item>((a) => ({ key: "a" + a.symbol, kind: "asset", label: a.name, sub: a.symbol, symbol: a.symbol, run: () => onSelectAsset(a.symbol) }));
    const exact = m.assets.find((a) => needle && (a.symbol.toLowerCase() === needle || a.name.toLowerCase() === needle));
    const trade: Item[] = exact
      ? (["BUY", "SELL"] as const).map((side) => ({ key: side + exact.symbol, kind: "action", label: `${side === "BUY" ? "Buy" : "Sell"} ${exact.name}`, sub: "Open the order ticket", icon: side === "BUY" ? "plus" : "arrowUpDown", run: () => onTrade(exact.symbol, side) }))
      : [];
    const acts = actions
      .filter((a) => !needle || a.label.toLowerCase().includes(needle))
      .map<Item>((a) => ({ key: a.id, kind: "action", label: a.label, sub: a.hint, icon: a.icon, run: a.run }));
    return [...trade, ...assets, ...acts];
  }, [q, m.assets, actions, onSelectAsset, onTrade]);

  const cur = Math.min(active, Math.max(0, items.length - 1));
  const choose = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    it.run();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = (cur + (e.key === "ArrowDown" ? 1 : -1) + items.length) % Math.max(1, items.length);
      setActive(next);
      listRef.current?.querySelector(`[data-i="${next}"]`)?.scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter") {
      e.preventDefault();
      choose(items[cur]);
    } else if (e.key === "Tab") {
      e.preventDefault();
      inputRef.current?.focus();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[12vh]" style={{ background: "var(--tx-overlay)" }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Search assets and actions" className="tx-card w-full max-w-xl overflow-hidden" style={{ boxShadow: "var(--tx-shadow)" }} onKeyDown={onKey}>
        <div className="flex items-center gap-3 border-b border-tx-line px-4">
          <Icon name="search" className="text-tx-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            placeholder="Search assets or type a command"
            className="h-14 w-full bg-transparent text-base outline-none"
            role="combobox"
            aria-expanded="true"
            aria-controls="tx-palette-list"
            aria-activedescendant={items[cur] ? `pal-${items[cur].key}` : undefined}
            aria-label="Search"
          />
          <kbd className="rounded border border-tx-line px-1.5 text-xs text-tx-muted">Esc</kbd>
        </div>
        <ul ref={listRef} id="tx-palette-list" role="listbox" aria-label="Results" className="tx-scroll max-h-[50vh] overflow-y-auto p-2">
          {items.length === 0 && <li className="px-3 py-6 text-center text-tx-muted">No matches for “{q}”.</li>}
          {items.map((it, i) => {
            const a = it.symbol ? m.assets.find((x) => x.symbol === it.symbol) : undefined;
            const chg = a ? ((a.price - a.open24h) / a.open24h) * 100 : 0;
            return (
              <li
                key={it.key}
                id={`pal-${it.key}`}
                data-i={i}
                role="option"
                aria-selected={i === cur}
                className={`flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 ${i === cur ? "bg-tx-surface2" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => choose(it)}
              >
                {a ? (
                  <CoinBadge symbol={a.symbol} color={a.color} size={30} />
                ) : (
                  <span className="grid h-[30px] w-[30px] place-items-center rounded-full bg-tx-primary-tint text-tx-primary-ink">
                    <Icon name={it.icon ?? "zap"} size={16} />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{it.label}</span>
                  <span className="block truncate text-xs text-tx-muted">{it.sub}</span>
                </span>
                {a && (
                  <span className="text-right text-sm num">
                    <span className="block font-semibold">{fmtUsd(a.price, true)}</span>
                    <span className={`block text-xs ${trendClass(chg)}`}>{fmtPct(chg)}</span>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex gap-4 border-t border-tx-line px-4 py-2 text-xs text-tx-muted">
          <span>↑↓ to move</span>
          <span>Enter to open</span>
          <span className="ml-auto">{m.assets.length} assets · 24/7</span>
        </div>
      </div>
    </div>
  );
}
