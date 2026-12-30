"use client";

import { engine } from "../engine";
import { useMarket } from "../useMarket";
import { Icon } from "./Icon";

export function Toasts() {
  const m = useMarket();
  return (
    <div className="pointer-events-none fixed bottom-20 right-4 z-50 flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2 lg:bottom-4" role="status" aria-live="polite">
      {m.toasts.map((t) => (
        <div key={t.id} className="tx-toast tx-card pointer-events-auto flex items-start gap-3 p-3" style={{ boxShadow: "var(--tx-shadow)" }}>
          <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full ${t.kind === "success" ? "bg-tx-up-tint text-tx-up" : t.kind === "error" ? "bg-tx-down-tint text-tx-down" : "bg-tx-primary-tint text-tx-primary-ink"}`}>
            <Icon name={t.kind === "success" ? "check" : t.kind === "error" ? "alert" : "info"} size={15} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold">{t.title}</p>
            {t.body && <p className="mt-0.5 text-xs text-tx-muted num">{t.body}</p>}
          </div>
          <button type="button" className="grid h-7 w-7 place-items-center rounded-full text-tx-muted hover:bg-tx-surface2" onClick={() => engine.dismissToast(t.id)} aria-label="Dismiss notification">
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
