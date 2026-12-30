import type { Metadata } from "next";
import { Bricolage_Grotesque, Instrument_Sans, JetBrains_Mono } from "next/font/google";
import "./globals.css";

// Headings: friendly geometric-humanist sans with character.
const display = Bricolage_Grotesque({ variable: "--font-display", subsets: ["latin"], display: "swap" });
// UI text: very readable at small sizes.
const ui = Instrument_Sans({ variable: "--font-ui", subsets: ["latin"], display: "swap" });
// Prices, ids, code.
const mono = JetBrains_Mono({ variable: "--font-mono", subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: { default: "LedgerBull", template: "%s · LedgerBull" },
  description:
    "Real-time trading and risk platform: live crypto prices, a C++ matching engine, pre- and post-trade risk, and a kill switch.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${display.variable} ${ui.variable} ${mono.variable}`}>
      <body style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>{children}</body>
    </html>
  );
}
