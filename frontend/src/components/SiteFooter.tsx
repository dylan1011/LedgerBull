import Link from "next/link";

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container row">
        <span>
          LedgerBull · paper trading on live crypto prices. No real money moves.
        </span>
        <span style={{ display: "flex", gap: 16 }}>
          <Link href="/trade">Platform</Link>
          <Link href="/docs">Docs</Link>
          <Link href="/help">Help</Link>
          <a href="https://github.com/dylan1011/LedgerBull">Source</a>
        </span>
      </div>
    </footer>
  );
}
