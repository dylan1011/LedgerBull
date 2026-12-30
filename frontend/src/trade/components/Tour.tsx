"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Icon } from "./Icon";

interface Step {
  target: string;
  title: string;
  body: string;
}

export const TOUR_STEPS: Step[] = [
  { target: "#portfolio", title: "Your account value", body: "This number and chart show what your account is worth. Pick 1D to ALL below the chart, and hover the line to read any moment." },
  { target: "#trade", title: "The order ticket", body: "Buy, sell or convert here. Choose Market, Limit or Stop-loss, enter dollars or coins, then review the fee and the risk checks." },
  { target: "#markets", title: "Markets", body: "Live prices for 10 coins. Click a row to open its chart. Star a coin to add it to your watchlist. Click a column name to sort." },
  { target: "#signals", title: "AI signals", body: "Each coin gets BUY, SELL or HOLD with a confidence and the reasons. Turn on the strategy runner to let it place orders inside your limits." },
  { target: "#activity", title: "Activity", body: "Open orders you can cancel, filled orders, recurring buys and your cash statement. Export any tab as CSV." },
  { target: "#risk", title: "Risk and system health", body: "Set your loss limit per coin. If it is passed, the kill switch stops trading on that coin. Switch a service off here to see the platform fail safely." },
  { target: "[data-tour=account]", title: "Your account", body: "Profile, settings, Learn and Log out live here. Press ⌘K any time to search." },
];

type Rect = { top: number; left: number; width: number; height: number };

export function Tour({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return <TourBody onClose={onClose} />;
}

function TourBody({ onClose }: { onClose: () => void }) {
  const [i, setI] = useState(0);
  const [rect, setRect] = useState<Rect | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const step = TOUR_STEPS[i];
  const last = i === TOUR_STEPS.length - 1;

  useEffect(() => {
    const el = document.querySelector(step.target) as HTMLElement | null;
    let raf = 0;
    const measure = () => {
      const node = document.querySelector(step.target) as HTMLElement | null;
      if (!node) return setRect(null);
      const r = node.getBoundingClientRect();
      const pad = 8;
      // Keep the spotlight inside the window when the target is taller than it.
      const top = Math.max(r.top - pad, 8);
      const bottom = Math.min(r.bottom + pad, window.innerHeight - 8);
      setRect({ top, left: Math.max(r.left - pad, 8), width: Math.min(r.width + pad * 2, window.innerWidth - 16), height: Math.max(40, bottom - top) });
    };
    el?.scrollIntoView({ behavior: "smooth", block: el.offsetHeight > window.innerHeight * 0.7 ? "start" : "center" });
    const t = setTimeout(() => {
      raf = requestAnimationFrame(measure);
    }, 420);
    const onMove = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      clearTimeout(t);
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [step.target]);

  useEffect(() => {
    card.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setI((v) => Math.min(v + 1, TOUR_STEPS.length - 1));
      if (e.key === "ArrowLeft") setI((v) => Math.max(v - 1, 0));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Place the card below the spotlight if there is room, else above, else inside the bottom of the screen.
  const cardStyle: CSSProperties = (() => {
    const w = Math.min(360, (typeof window !== "undefined" ? window.innerWidth : 400) - 24);
    if (!rect) return { top: "50%", left: "50%", width: w, transform: "translate(-50%, -50%)" };
    const vh = window.innerHeight;
    const left = Math.min(Math.max(12, rect.left), window.innerWidth - w - 12);
    if (rect.top + rect.height + 200 < vh) return { top: rect.top + rect.height + 12, left, width: w };
    if (rect.top > 220) return { top: rect.top - 12, left, width: w, transform: "translateY(-100%)" };
    return { bottom: 16, left: "50%", width: w, transform: "translateX(-50%)" };
  })();

  return (
    <div className="fixed inset-0 z-[60]" role="presentation">
      <div className="absolute inset-0" onClick={onClose} aria-hidden="true" style={rect ? undefined : { background: "var(--tx-overlay)" }} />
      {rect && <div className="tour-spot pointer-events-none absolute rounded-2xl" style={{ ...rect, boxShadow: "0 0 0 9999px var(--tx-overlay), 0 0 0 3px var(--tx-coral)" }} aria-hidden="true" />}
      <div ref={card} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body" className="tx-card absolute p-5 outline-none" style={{ ...cardStyle, boxShadow: "var(--tx-shadow)" }}>
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs font-bold uppercase tracking-wider text-tx-muted num">
            Step {i + 1} of {TOUR_STEPS.length}
          </p>
          <button type="button" onClick={onClose} className="grid h-8 w-8 place-items-center rounded-full text-tx-muted hover:bg-tx-surface" aria-label="Close tour">
            <Icon name="x" size={16} />
          </button>
        </div>
        <h2 id="tour-title" key={"t" + i} className="lr-fade mt-1 text-lg font-bold">
          {step.title}
        </h2>
        <p id="tour-body" key={"b" + i} className="lr-fade mt-1 text-sm text-tx-muted">
          {step.body}
        </p>
        <div className="mt-4 flex items-center gap-1.5" aria-hidden="true">
          {TOUR_STEPS.map((s, k) => (
            <span key={s.target} className={`h-1.5 rounded-full transition-all ${k === i ? "w-6 bg-tx-coral" : "w-1.5 bg-tx-surface2"}`} />
          ))}
        </div>
        <div className="mt-4 flex justify-between gap-2">
          <button type="button" className="tx-btn !min-h-9 text-sm" onClick={() => setI((v) => Math.max(0, v - 1))} disabled={i === 0}>
            Back
          </button>
          <button type="button" className="tx-btn tx-btn-primary !min-h-9 text-sm" onClick={() => (last ? onClose() : setI((v) => v + 1))}>
            {last ? "Finish" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
