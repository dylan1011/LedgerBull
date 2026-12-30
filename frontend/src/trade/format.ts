import type { Range } from "./types";

const usd2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd4 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 4, maximumFractionDigits: 4 });
const compactUsd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2 });

/** Dollars. Prices under $1 get four decimals. */
export function fmtUsd(v: number, precise = false): string {
  if (!Number.isFinite(v)) return "-";
  return precise && Math.abs(v) < 1 ? usd4.format(v) : usd2.format(v);
}

export function fmtSignedUsd(v: number): string {
  const s = fmtUsd(Math.abs(v));
  return (v > 0 ? "+" : v < 0 ? "-" : "") + s;
}

export function fmtCompactUsd(v: number): string {
  return compactUsd.format(v);
}

export function fmtPct(v: number): string {
  if (!Number.isFinite(v)) return "-";
  return (v > 0 ? "+" : "") + v.toFixed(2) + "%";
}

export function fmtQty(v: number, max = 6): string {
  return v.toLocaleString("en-US", { maximumFractionDigits: max });
}

export function fmtTime(t: number, range: Range = "1D"): string {
  const d = new Date(t);
  if (range === "1D") return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
  if (range === "1W" || range === "1M") {
    return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function fmtDateTime(t: number): string {
  return new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function trendClass(v: number): string {
  return v > 0 ? "text-tx-up" : v < 0 ? "text-tx-down" : "text-tx-muted";
}

export const round2 = (v: number) => Math.round(v * 100) / 100;
export const round8 = (v: number) => Math.round(v * 1e8) / 1e8;
