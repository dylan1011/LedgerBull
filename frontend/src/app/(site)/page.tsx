import Link from "next/link";
import { DepthMeter } from "@/components/DepthMeter";

const flow = [
  { title: "Live prices in", text: "Coinbase prices stream in, get saved for history and cached for instant reads." },
  { title: "Signal decides", text: "A small model reads recent price bars and says BUY, SELL or HOLD, with how sure it is." },
  { title: "Risk checks first", text: "Size, total value, price distance, position limit and the kill switch. Any doubt means no." },
  { title: "Engine matches", text: "A C++ matching engine pairs orders by price, then time, and writes every event to disk first." },
  { title: "Trades recorded", text: "Each trade record is saved once, with its own id, so nothing is counted twice." },
  { title: "Position updates", text: "Net position and profit or loss are worked out lot by lot, oldest first." },
];

const safety = [
  {
    title: "Fails closed",
    text: "If the system cannot check something, like your position or the market price, the order is stopped. It never assumes.",
    icon: "M12 3l8 4v5c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V7z",
  },
  {
    title: "Kill switch",
    text: "When losses on a symbol pass your limit, trading on it halts. Only an admin can turn it back on, and that is logged.",
    icon: "M12 2v10M6.3 6.3a8 8 0 1 0 11.4 0",
  },
  {
    title: "Recovers by itself",
    text: "If a part goes down, calls fail fast with a clear message, and things come back on their own when it returns.",
    icon: "M4 12a8 8 0 0 1 13.7-5.7L20 8M20 4v4h-4M20 12a8 8 0 0 1-13.7 5.7L4 16M4 20v-4h4",
  },
  {
    title: "Locked down",
    text: "Sign-in tokens on every request, HTTPS at the front door, encrypted engine link, and per-user rate limits.",
    icon: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z",
  },
];

function Icon({ d }: { d: string }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export default function Home() {
  return (
    <>
      <section className="hero">
        <div className="container hero-grid">
          <div>
            <DepthMeter label="Paper trading on live prices" />
            <h1 style={{ marginTop: 20 }}>
              Trade with a safety net that <span className="ledger-rule">always checks first</span>.
            </h1>
            <p className="lead">
              LedgerBull is a real-time trading and risk platform. Live crypto prices, a real matching engine, and risk
              checks before and after every trade. No real money moves.
            </p>
            <div className="hero-actions">
              <Link className="btn btn-primary" href="/trade">
                Open the platform
              </Link>
              <Link className="btn" href="/docs">
                Read the docs
              </Link>
            </div>
          </div>

          <aside className="ticket" aria-label="Example order ticket">
            <div className="ticket-row">
              <span className="label">ORDER</span>
              <span>#1798512 · LIMIT</span>
            </div>
            <div className="ticket-row">
              <span className="label">SYMBOL</span>
              <span>BTC-USD</span>
            </div>
            <div className="ticket-row">
              <span className="label">SIDE</span>
              <span className="badge badge-up">BUY 1</span>
            </div>
            <div className="ticket-row">
              <span className="label">RISK</span>
              <span>5 of 5 checks passed</span>
            </div>
            <div className="ticket-row">
              <span className="label">STATUS</span>
              <span className="badge badge-primary">RESTING ON BOOK</span>
            </div>
            <div className="ticket-row">
              <span className="label">SOURCE</span>
              <span className="badge badge-accent">STRATEGY</span>
            </div>
          </aside>
        </div>
      </section>

      <section className="section" aria-labelledby="flow-title" style={{ background: "var(--lb-surface)" }}>
        <div className="container">
          <span className="eyebrow">How an order moves</span>
          <h2 id="flow-title">From a price tick to your position, in six steps</h2>
          <p className="lead">Each step is its own service with its own database, so one part can fail without breaking the others.</p>
          <ol className="steps" style={{ marginTop: 32 }}>
            {flow.map((step) => (
              <li key={step.title}>
                <h3>{step.title}</h3>
                <p style={{ color: "var(--lb-ink-muted)" }}>{step.text}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="section" aria-labelledby="safety-title">
        <div className="container">
          <span className="eyebrow">Built to be safe</span>
          <h2 id="safety-title">What keeps it trustworthy</h2>
          <div className="lb-grid grid-2" style={{ marginTop: 32 }}>
            {safety.map((item) => (
              <div key={item.title} className="card">
                <div className="icon">
                  <Icon d={item.icon} />
                </div>
                <h3>{item.title}</h3>
                <p style={{ color: "var(--lb-ink-muted)" }}>{item.text}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <div className="card" style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <h2 style={{ marginBottom: 8 }}>New here?</h2>
              <p style={{ margin: 0, color: "var(--lb-ink-muted)" }}>
                Start with the plain-English help, or jump straight into the API reference.
              </p>
            </div>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              <Link className="btn" href="/help">
                Help center
              </Link>
              <Link className="btn btn-primary" href="/docs#api">
                API reference
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
