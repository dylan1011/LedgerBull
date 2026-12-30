import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";

// Trading screen type: crisp at small sizes, with tabular figures for prices.
const trade = Plus_Jakarta_Sans({ variable: "--font-trade", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: "Platform",
  description: "Trade crypto on simulated live prices with pre-trade risk checks, a kill switch and circuit breakers.",
};

export default function TradeLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <div className={`${trade.variable} flex-1`}>{children}</div>;
}
