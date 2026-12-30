import type { Metadata } from "next";

export const metadata: Metadata = { title: "Docs" };

type Endpoint = { method: "GET" | "POST"; path: string; desc: string; role?: string };

const groups: { id: string; title: string; intro: string; items: Endpoint[] }[] = [
  {
    id: "auth",
    title: "Sign in",
    intro: "Get a token first. Send it on every other call as Authorization: Bearer <token>. Tokens last 60 minutes.",
    items: [
      { method: "POST", path: "/api/auth/register", desc: "Create a TRADER account" },
      { method: "POST", path: "/api/auth/login", desc: "Get a token" },
      { method: "GET", path: "/api/auth/me", desc: "Who am I" },
    ],
  },
  {
    id: "orders",
    title: "Orders",
    intro: "Every order goes through the risk checks first. The order_id is yours: sending the same id twice is safe, the second one is refused with 409.",
    items: [
      { method: "POST", path: "/api/execution/orders", desc: "Place a LIMIT or MARKET order" },
      { method: "GET", path: "/api/execution/orders", desc: "List orders (paged)" },
      { method: "GET", path: "/api/execution/orders/{orderId}", desc: "One order with its trade records" },
      { method: "POST", path: "/api/execution/orders/{orderId}/cancel", desc: "Cancel a resting order" },
      { method: "GET", path: "/api/execution/book/{symbol}", desc: "Current order book" },
      { method: "GET", path: "/api/execution/fills?after_id=0&limit=500", desc: "Trade records, paged by id" },
    ],
  },
  {
    id: "positions",
    title: "Positions and risk",
    intro: "Net position, realized and unrealized profit or loss (oldest lots first), and the kill-switch state per symbol.",
    items: [
      { method: "GET", path: "/api/positions", desc: "All positions" },
      { method: "GET", path: "/api/positions/{symbol}", desc: "One position + kill-switch state" },
      { method: "POST", path: "/api/positions/{symbol}/risk/reset", desc: "Turn trading back on after a halt", role: "ADMIN" },
      { method: "POST", path: "/api/positions/recompute", desc: "Rebuild positions from trade records", role: "ADMIN" },
    ],
  },
  {
    id: "market",
    title: "Market data",
    intro: "Live prices from Coinbase, stored for history.",
    items: [
      { method: "GET", path: "/api/market-data/latest/{symbol}", desc: "Latest price" },
      { method: "GET", path: "/api/market-data/history/{symbol}?minutes=60", desc: "Price history (1-1440 minutes)" },
    ],
  },
  {
    id: "signals",
    title: "Signals and strategy",
    intro: "Signals are advice only. The strategy runner is OFF by default, long-only by default, and its orders still go through every risk check.",
    items: [
      { method: "GET", path: "/api/signals/{symbol}", desc: "Latest BUY / SELL / HOLD signal" },
      { method: "GET", path: "/api/signals/{symbol}/history?limit=50", desc: "Saved signal history" },
      { method: "GET", path: "/api/strategy/status", desc: "Runner settings and state" },
      { method: "GET", path: "/api/strategy/decisions?limit=50", desc: "Every decision with its reason" },
      { method: "POST", path: "/api/strategy/run-once?dry_run=true", desc: "Run one decision cycle", role: "ADMIN" },
    ],
  },
  {
    id: "health",
    title: "Health",
    intro: "See which parts are up. A circuit that is OPEN means that service is down and calls to it fail fast.",
    items: [{ method: "GET", path: "/api/gateway/circuits", desc: "State of each backend circuit" }],
  },
];

const services = [
  ["API gateway", "8080 (HTTPS)", "Sign-in check, roles, rate limits, routing"],
  ["Market data", "8081", "Live prices, history, price cache"],
  ["Execution", "8082", "Order checks, risk, talks to the engine"],
  ["Position", "8083", "Positions, profit and loss, kill switch"],
  ["Strategy signals", "8084", "Signals and the strategy runner (Python)"],
  ["Auth", "8085", "Users and sign-in tokens"],
  ["Matching engine", "50051 (gRPC, mTLS)", "Order book and matching (C++)"],
];

const errors = [
  ["400", "Your order was checked and refused. The message says which rule, for example size or position limit."],
  ["401", "Missing, wrong or expired token. Sign in again."],
  ["403", "Signed in, but this action needs the ADMIN role."],
  ["409", "That order_id already exists. Nothing new was placed."],
  ["429", "Too many requests this minute. Wait for the Retry-After seconds."],
  ["503", "A part of the system is down. Calls fail fast instead of hanging. Try again after Retry-After."],
  ["504", "The engine did not answer in time. The order is marked UNKNOWN and gets settled automatically."],
];

const toc = [
  ["start", "Quick start"],
  ["architecture", "Architecture"],
  ["api", "API reference"],
  ["errors", "Errors"],
  ["safety", "Safety rules"],
];

export default function DocsPage() {
  return (
    <div className="container docs-layout">
      <nav className="toc" aria-label="On this page">
        <span className="eyebrow">On this page</span>
        <ol>
          {toc.map(([id, label]) => (
            <li key={id}>
              <a href={`#${id}`}>{label}</a>
            </li>
          ))}
        </ol>
      </nav>

      <article className="prose">
        <span className="eyebrow">Documentation</span>
        <h1>
          LedgerBull <span className="ledger-rule">docs</span>
        </h1>
        <p className="lead">Everything you need to call the platform: how it fits together, every endpoint, and what each error means.</p>

        <h2 id="start">Quick start</h2>
        <p>1. Sign in and keep the token.</p>
        <pre>{`curl --cacert certs/ca.crt -X POST https://localhost:8080/api/auth/login \\
  -H 'Content-Type: application/json' \\
  -d '{"username":"admin","password":"<your password>"}'`}</pre>
        <p>2. Place a resting limit order.</p>
        <pre>{`curl --cacert certs/ca.crt -X POST https://localhost:8080/api/execution/orders \\
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \\
  -d '{"order_id":"1001","symbol":"BTC-USD","side":"BUY","type":"LIMIT","price":90000,"quantity":1}'`}</pre>
        <p>3. Check your position.</p>
        <pre>{`curl --cacert certs/ca.crt -H "Authorization: Bearer $TOKEN" https://localhost:8080/api/positions/BTC-USD`}</pre>
        <div className="callout">
          <p>
            Prices are whole numbers of cents inside the system, so money is never rounded by floating point. The API takes and
            returns normal prices like <code>90000.50</code>.
          </p>
        </div>

        <h2 id="architecture">Architecture</h2>
        <p>Each service owns its own database. They talk over REST, and execution talks to the engine over gRPC.</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Service</th>
                <th scope="col">Port</th>
                <th scope="col">Job</th>
              </tr>
            </thead>
            <tbody>
              {services.map(([name, port, job]) => (
                <tr key={name}>
                  <td>{name}</td>
                  <td className="mono">{port}</td>
                  <td>{job}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 id="api">API reference</h2>
        <p>
          All calls go to <code>https://localhost:8080</code> and need a token, except login and register.
        </p>
        {groups.map((group) => (
          <section key={group.id} aria-labelledby={`api-${group.id}`}>
            <h3 id={`api-${group.id}`}>{group.title}</h3>
            <p style={{ color: "var(--lb-ink-muted)" }}>{group.intro}</p>
            {group.items.map((item) => (
              <div key={item.method + item.path} className="endpoint">
                <span className={`method method-${item.method.toLowerCase()}`}>{item.method}</span>
                <span className="path">{item.path}</span>
                {item.role ? <span className="badge badge-accent">{item.role}</span> : null}
                <span className="desc">{item.desc}</span>
              </div>
            ))}
          </section>
        ))}

        <h3>Order body</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Field</th>
                <th scope="col">Required</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr><td className="mono">order_id</td><td>yes</td><td>Numeric string, unique. Reuse it on retry.</td></tr>
              <tr><td className="mono">symbol</td><td>yes</td><td>For now <code>BTC-USD</code>.</td></tr>
              <tr><td className="mono">side</td><td>yes</td><td><code>BUY</code> or <code>SELL</code>.</td></tr>
              <tr><td className="mono">type</td><td>yes</td><td><code>LIMIT</code> or <code>MARKET</code>.</td></tr>
              <tr><td className="mono">price</td><td>LIMIT only</td><td>Must be near the market price.</td></tr>
              <tr><td className="mono">quantity</td><td>yes</td><td>Whole units, 1 to 1000.</td></tr>
              <tr><td className="mono">source</td><td>no</td><td><code>MANUAL</code> (default) or <code>STRATEGY</code>.</td></tr>
            </tbody>
          </table>
        </div>

        <h2 id="errors">Errors</h2>
        <p>
          Every error has a JSON body like <code>{`{"error":"..."}`}</code> that says what happened in plain words.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Code</th>
                <th scope="col">What it means</th>
              </tr>
            </thead>
            <tbody>
              {errors.map(([code, meaning]) => (
                <tr key={code}>
                  <td className="mono">{code}</td>
                  <td>{meaning}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 id="safety">Safety rules</h2>
        <ul>
          <li><strong>Fail closed:</strong> if position or price data cannot be read, the order is refused.</li>
          <li><strong>Before the trade:</strong> size limit, total value limit, price must be close to the market, position limit, kill switch.</li>
          <li><strong>After the trade:</strong> when the loss on a symbol passes your limit, that symbol halts until an admin turns it back on.</li>
          <li><strong>No double orders:</strong> order submits are never retried blindly; the same order_id is refused the second time.</li>
          <li><strong>Fast failure:</strong> when a part is down, a circuit breaker answers at once with 503 instead of making you wait.</li>
        </ul>
      </article>
    </div>
  );
}
