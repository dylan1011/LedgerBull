import type { Metadata } from "next";
import Link from "next/link";
import { type Faq, FaqSearch } from "@/components/FaqSearch";

export const metadata: Metadata = { title: "Help" };

const faqs: Faq[] = [
  {
    topic: "Basics",
    q: "Is this real money?",
    a: "No. Prices are real and live, and the matching engine is real, but every order is a paper trade on our own engine. Nothing reaches an exchange.",
  },
  {
    topic: "Sign in",
    q: "How do I sign in?",
    a: "Send your username and password to POST /api/auth/login. You get a token back. Put it on every call as 'Authorization: Bearer <token>'. It lasts 60 minutes.",
  },
  {
    topic: "Sign in",
    q: "I get 401. What happened?",
    a: "Your token is missing, wrong, or older than 60 minutes. Sign in again to get a new one.",
  },
  {
    topic: "Sign in",
    q: "I get 403. What happened?",
    a: "You are signed in, but the action needs the ADMIN role, for example turning trading back on after a kill-switch halt.",
  },
  {
    topic: "Orders",
    q: "Why was my order refused?",
    a: "The error message names the rule. Common ones: the quantity is above 1000, the total value is too big, the price is too far from the market, or the trade would push your position past the limit.",
  },
  {
    topic: "Orders",
    q: "What does 'position data unavailable (fail-closed)' mean?",
    a: "The system could not check your current position, so it stopped the order to be safe. It does not guess. Try again in a few seconds.",
  },
  {
    topic: "Orders",
    q: "I sent the same order twice by mistake. Do I have two orders?",
    a: "No. The order_id is the key. The second one gets 409 and nothing new is placed. This is why retrying with the same order_id is always safe.",
  },
  {
    topic: "Orders",
    q: "My order says UNKNOWN. Is it lost?",
    a: "No. The engine did not answer in time, so we do not know yet if it reached the book. Within about 10 seconds of the engine answering again, it is settled: cancelled if it was resting, or rejected if it never arrived.",
  },
  {
    topic: "Limits",
    q: "I get 429 Too Many Requests.",
    a: "You hit the per-minute limit: 30 orders, 300 other calls, or 10 sign-in tries. Wait the number of seconds in the Retry-After header.",
  },
  {
    topic: "Outages",
    q: "I get 503 Service Unavailable.",
    a: "One part of the system is down. Instead of hanging, the call fails at once. The body says which service. It usually recovers by itself; try again after Retry-After.",
  },
  {
    topic: "Risk",
    q: "Trading on a symbol stopped. Why?",
    a: "The kill switch tripped because the loss on that symbol passed your limit. It never turns back on by itself. An admin has to reset it, and the reset is logged.",
  },
  {
    topic: "Strategy",
    q: "Will the strategy trade for me without asking?",
    a: "Only if an admin turns it on. It is off by default and long-only by default, so it only sells what you hold. Every order it sends still passes all risk checks, and every decision is saved with its reason.",
  },
];

const glossary = [
  ["Order book", "The list of buy and sell orders waiting to be matched."],
  ["Resting order", "A limit order that did not match yet and is waiting on the book."],
  ["Trade record", "What gets saved when two orders match: price, quantity, who bought, who sold."],
  ["Net position", "How much you hold now: buys minus sells."],
  ["Realized P&L", "Profit or loss already locked in by closing a position."],
  ["Kill switch", "Stops trading on a symbol when losses pass your limit."],
];

export default function HelpPage() {
  return (
    <>
      <section className="hero" style={{ paddingBottom: 32 }}>
        <div className="container">
          <span className="eyebrow">Help center</span>
          <h1>
            How can we <span className="ledger-rule">help</span>?
          </h1>
          <p className="lead">Short, plain answers. If something looks wrong, the error message usually says exactly why.</p>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <FaqSearch faqs={faqs} />
        </div>
      </section>

      <section className="section-tight" aria-labelledby="glossary-title">
        <div className="container">
          <h2 id="glossary-title">Words you will see</h2>
          <div className="lb-grid grid-3" style={{ marginTop: 24 }}>
            {glossary.map(([term, meaning]) => (
              <div key={term} className="card">
                <h3>{term}</h3>
                <p style={{ color: "var(--lb-ink-muted)" }}>{meaning}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="section-tight">
        <div className="container">
          <div className="callout">
            <p>
              Need the exact request format? See the <Link href="/docs#api">API reference</Link> and the{" "}
              <Link href="/docs#errors">error table</Link>.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
