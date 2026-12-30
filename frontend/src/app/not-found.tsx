import Link from "next/link";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteHeader } from "@/components/SiteHeader";

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main id="main" style={{ flex: 1 }}>
        <section className="hero">
          <div className="container">
            <span className="eyebrow">404</span>
            <h1>
              This page is <span className="ledger-rule">not on the books</span>.
            </h1>
            <p className="lead">The link may be old. Try one of these instead.</p>
            <div className="hero-actions">
              <Link className="btn btn-primary" href="/">
                Overview
              </Link>
              <Link className="btn" href="/trade">
                Platform
              </Link>
              <Link className="btn" href="/docs">
                Docs
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
