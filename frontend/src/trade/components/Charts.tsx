"use client";

import { useId, useState, type KeyboardEvent, type PointerEvent } from "react";
import { fmtCompactUsd, fmtQty, fmtTime, fmtUsd } from "../format";
import type { Candle, OrderBook, Range } from "../types";
import { useElementWidth } from "../useMarket";

export interface LinePoint {
  t: number;
  v: number;
}

const UP = "var(--tx-up)";
const DOWN = "var(--tx-down)";

export function Sparkline({ data, width = 96, height = 32, label }: { data: number[]; width?: number; height?: number; label?: string }) {
  if (data.length < 2) return <span className="tx-skel block" style={{ width, height }} />;
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const d = hi - lo || 1;
  const up = data[data.length - 1] >= data[0];
  const pts = data.map((v, i) => `${((i / (data.length - 1)) * width).toFixed(1)},${(height - 2 - ((v - lo) / d) * (height - 4)).toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <polyline points={pts} fill="none" stroke={up ? UP : DOWN} strokeWidth={1.6} strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/* ---------- Line / area chart with crosshair ---------- */

export function LineChart({
  points,
  range,
  height = 300,
  format = (v: number) => fmtUsd(v, true),
  label,
  onHover,
}: {
  points: LinePoint[];
  range: Range;
  height?: number;
  format?: (v: number) => string;
  label: string;
  /** Index of the hovered point, so the caller reads the same point the tooltip shows. */
  onHover?: (index: number | null) => void;
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, "");
  const n = points.length;
  const W = Math.max(width, 200);
  const padTop = 28;
  const padBottom = 8;
  const vals = points.map((p) => p.v);
  const lo = n ? Math.min(...vals) : 0;
  const hi = n ? Math.max(...vals) : 1;
  const span = hi - lo || Math.max(1, hi * 0.01);
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * (W - 2) + 1 : W / 2);
  const y = (v: number) => padTop + (1 - (v - lo) / span) * (height - padTop - padBottom);
  const up = n < 2 || points[n - 1].v >= points[0].v;
  const color = up ? UP : DOWN;
  const line = points.map((p, i) => `${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const idx = hover === null ? null : Math.min(Math.max(hover, 0), n - 1);

  const pick = (i: number | null) => {
    setHover(i);
    onHover?.(i === null || !n ? null : Math.min(Math.max(i, 0), n - 1));
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    pick(Math.round(((e.clientX - r.left) / r.width) * (n - 1)));
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const cur = idx ?? n - 1;
    const step = e.shiftKey ? 10 : 1;
    pick(e.key === "Home" ? 0 : e.key === "End" ? n - 1 : e.key === "ArrowLeft" ? cur - step : cur + step);
  };

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      {n < 2 || !width ? (
        <div className="tx-skel h-full w-full" />
      ) : (
        <svg
          width={W}
          height={height}
          viewBox={`0 0 ${W} ${height}`}
          role="img"
          aria-label={`${label}. Use left and right arrow keys to read values.`}
          tabIndex={0}
          className="block touch-none outline-none"
          onPointerMove={onMove}
          onPointerDown={onMove}
          onPointerLeave={() => pick(null)}
          onKeyDown={onKey}
          onBlur={() => pick(null)}
        >
          <defs>
            <linearGradient id={`g${gid}`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.18} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <line x1={0} x2={W} y1={y(points[0].v)} y2={y(points[0].v)} stroke="var(--tx-border)" strokeDasharray="2 5" />
          <polygon points={`1,${height} ${line} ${x(n - 1)},${height}`} fill={`url(#g${gid})`} />
          <polyline points={line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {idx === null ? (
            <circle cx={x(n - 1)} cy={y(points[n - 1].v)} r={4} fill={color}>
              <animate attributeName="r" values="4;7;4" dur="1.5s" repeatCount="indefinite" />
            </circle>
          ) : (
            <g>
              <line x1={x(idx)} x2={x(idx)} y1={padTop - 6} y2={height} stroke="var(--tx-muted)" strokeWidth={1} />
              <circle cx={x(idx)} cy={y(points[idx].v)} r={5} fill={color} stroke="var(--tx-bg)" strokeWidth={2} />
            </g>
          )}
        </svg>
      )}
      {idx !== null && n > 1 && width > 0 && (
        <div
          className="pointer-events-none absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-semibold text-tx-muted num"
          style={{ left: Math.min(Math.max(x(idx), 70), W - 70) }}
        >
          {fmtTime(points[idx].t, range)} · <span className="text-tx-ink">{format(points[idx].v)}</span>
        </div>
      )}
    </div>
  );
}

/* ---------- Candlestick chart with volume ---------- */

export function CandleChart({ candles, range, height = 300, label }: { candles: Candle[]; range: Range; height?: number; label: string }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const n = candles.length;
  const W = Math.max(width, 200);
  const axis = 72;
  const volH = 48;
  const priceH = height - volH - 12;
  const plotW = W - axis;
  const lo = n ? Math.min(...candles.map((c) => c.l)) : 0;
  const hi = n ? Math.max(...candles.map((c) => c.h)) : 1;
  const span = hi - lo || 1;
  const vMax = n ? Math.max(...candles.map((c) => c.v)) : 1;
  const step = n ? plotW / n : 1;
  const bodyW = Math.max(2, step * 0.62);
  const y = (v: number) => 8 + (1 - (v - lo) / span) * (priceH - 16);
  const idx = hover === null ? null : Math.min(Math.max(hover, 0), n - 1);
  const c = idx === null ? candles[n - 1] : candles[idx];
  const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => lo + span * f);

  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(px > plotW ? null : Math.floor(px / step));
  };

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      {!n || !width ? (
        <div className="tx-skel h-full w-full" />
      ) : (
        <>
          <svg width={W} height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={label} className="block touch-none" onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={() => setHover(null)}>
            {grid.map((g) => (
              <g key={g}>
                <line x1={0} x2={plotW} y1={y(g)} y2={y(g)} stroke="var(--tx-border)" strokeDasharray="2 4" />
                <text x={plotW + 8} y={y(g) + 4} fontSize={11} fill="var(--tx-muted)" className="num">
                  {fmtUsd(g, true)}
                </text>
              </g>
            ))}
            {candles.map((k, i) => {
              const up = k.c >= k.o;
              const col = up ? UP : DOWN;
              const cx = i * step + step / 2;
              const top = y(Math.max(k.o, k.c));
              const bh = Math.max(1, Math.abs(y(k.o) - y(k.c)));
              const vh = (k.v / vMax) * volH;
              return (
                <g key={k.t} opacity={idx === null || idx === i ? 1 : 0.55}>
                  <line x1={cx} x2={cx} y1={y(k.h)} y2={y(k.l)} stroke={col} strokeWidth={1} />
                  <rect x={cx - bodyW / 2} y={top} width={bodyW} height={bh} fill={col} rx={1} />
                  <rect x={cx - bodyW / 2} y={height - vh} width={bodyW} height={vh} fill={col} opacity={0.35} />
                </g>
              );
            })}
            {idx !== null && <line x1={idx * step + step / 2} x2={idx * step + step / 2} y1={0} y2={height} stroke="var(--tx-muted)" strokeDasharray="3 3" />}
          </svg>
          {c && (
            <div className="pointer-events-none absolute left-2 top-1 flex flex-wrap gap-x-3 text-xs text-tx-muted num">
              <span>{fmtTime(c.t, range === "1D" ? "1W" : range)}</span>
              <span>
                O <b className="text-tx-ink">{fmtUsd(c.o, true)}</b>
              </span>
              <span>
                H <b className="text-tx-ink">{fmtUsd(c.h, true)}</b>
              </span>
              <span>
                L <b className="text-tx-ink">{fmtUsd(c.l, true)}</b>
              </span>
              <span>
                C <b className={c.c >= c.o ? "text-tx-up" : "text-tx-down"}>{fmtUsd(c.c, true)}</b>
              </span>
              <span>Vol {fmtCompactUsd(c.v)}</span>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Depth chart ---------- */

export function DepthChart({ book, height = 300, symbol }: { book: OrderBook; height?: number; symbol: string }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const [hover, setHover] = useState<{ side: "bid" | "ask"; i: number } | null>(null);
  const W = Math.max(width, 200);
  const bids = book.bids;
  const asks = book.asks;
  const minP = bids[bids.length - 1]?.price ?? 0;
  const maxP = asks[asks.length - 1]?.price ?? 1;
  const maxT = Math.max(bids[bids.length - 1]?.total ?? 1, asks[asks.length - 1]?.total ?? 1);
  const x = (p: number) => ((p - minP) / (maxP - minP || 1)) * W;
  const y = (t: number) => height - 20 - (t / maxT) * (height - 44);
  const mid = (bids[0].price + asks[0].price) / 2;
  const area = (levels: typeof bids, dir: "bid" | "ask") => {
    let d = `M${x(mid)},${y(0)}`;
    let prevT = 0;
    for (const l of levels) {
      d += ` L${x(l.price)},${y(prevT)} L${x(l.price)},${y(l.total)}`;
      prevT = l.total;
    }
    const endX = dir === "bid" ? 0 : W;
    d += ` L${endX},${y(prevT)} L${endX},${y(0)} Z`;
    return d;
  };
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = minP + ((e.clientX - r.left) / r.width) * (maxP - minP);
    if (p <= mid) {
      const i = bids.findIndex((l) => l.price <= p);
      setHover({ side: "bid", i: i < 0 ? bids.length - 1 : Math.max(0, i - 1) });
    } else {
      const i = asks.findIndex((l) => l.price >= p);
      setHover({ side: "ask", i: i < 0 ? asks.length - 1 : Math.max(0, i - 1) });
    }
  };
  const hv = hover ? (hover.side === "bid" ? bids[hover.i] : asks[hover.i]) : null;

  return (
    <div ref={ref} className="relative w-full select-none" style={{ height }}>
      {!width ? (
        <div className="tx-skel h-full w-full" />
      ) : (
        <svg width={W} height={height} viewBox={`0 0 ${W} ${height}`} role="img" aria-label={`${symbol} order book depth`} className="block touch-none" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
          <path d={area(bids, "bid")} fill={UP} fillOpacity={0.16} stroke={UP} strokeWidth={1.5} />
          <path d={area(asks, "ask")} fill={DOWN} fillOpacity={0.16} stroke={DOWN} strokeWidth={1.5} />
          <line x1={x(mid)} x2={x(mid)} y1={18} y2={height - 20} stroke="var(--tx-muted)" strokeDasharray="3 3" />
          <text x={x(mid)} y={14} textAnchor="middle" fontSize={11} fill="var(--tx-muted)" className="num">
            Mid {fmtUsd(mid, true)} · spread {fmtUsd(book.spread, true)}
          </text>
          {[minP, mid, maxP].map((p, i) => (
            <text key={i} x={i === 0 ? 4 : i === 2 ? W - 4 : x(mid)} y={height - 4} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} fontSize={11} fill="var(--tx-muted)" className="num">
              {fmtUsd(p, true)}
            </text>
          ))}
          {hv && <circle cx={x(hv.price)} cy={y(hv.total)} r={4} fill={hover?.side === "bid" ? UP : DOWN} />}
        </svg>
      )}
      {hv && (
        <div className="pointer-events-none absolute right-2 top-6 rounded-lg border border-tx-line bg-tx-bg px-3 py-2 text-xs shadow num">
          <div className={hover?.side === "bid" ? "font-bold text-tx-up" : "font-bold text-tx-down"}>{hover?.side === "bid" ? "Bids" : "Asks"} to {fmtUsd(hv.price, true)}</div>
          <div className="text-tx-muted">
            Total {fmtQty(hv.total, 4)} {symbol}
          </div>
        </div>
      )}
    </div>
  );
}
