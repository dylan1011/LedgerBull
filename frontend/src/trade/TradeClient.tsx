"use client";

import dynamic from "next/dynamic";

/* The trading screen runs only in the browser: its simulated market starts
   from the current time and random ticks, so server HTML could never match. */
const TradeApp = dynamic(() => import("./TradeApp"), {
  ssr: false,
  loading: () => (
    <div className="lbt grid min-h-screen place-items-center" aria-busy="true">
      <p className="text-sm text-tx-muted">Connecting to the market feed…</p>
    </div>
  ),
});

export default function TradeClient() {
  return <TradeApp />;
}
