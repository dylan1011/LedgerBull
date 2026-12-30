"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

export type Faq = { q: string; a: string; topic: string };

export function FaqSearch({ faqs }: { faqs: Faq[] }) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return faqs;
    return faqs.filter((f) => (f.q + " " + f.a + " " + f.topic).toLowerCase().includes(q));
  }, [faqs, query]);

  return (
    <div>
      <label htmlFor="faq-search" className="eyebrow">
        Search the help
      </label>
      <div className="search">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-4-4" />
        </svg>
        <input
          id="faq-search"
          type="search"
          placeholder="Try: 429, kill switch, token"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <p aria-live="polite" style={{ color: "var(--lb-ink-muted)", fontSize: "0.92rem", marginTop: 12 }}>
        {shown.length} of {faqs.length} answers
      </p>
      <div className="faq">
        {shown.map((f) => (
          <details key={f.q}>
            <summary>
              <span>
                <span className="badge" style={{ marginRight: 10 }}>
                  {f.topic}
                </span>
                {f.q}
              </span>
            </summary>
            <div className="answer">{f.a}</div>
          </details>
        ))}
        {shown.length === 0 ? (
          <div className="card">
            <p>
              No answer matches that yet. Check the <Link href="/docs#errors">error table</Link> in the docs.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}
