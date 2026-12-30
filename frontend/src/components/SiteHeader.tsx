"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "./Logo";

const links = [
  { href: "/", label: "Overview" },
  { href: "/trade", label: "Platform" },
  { href: "/docs", label: "Docs" },
  { href: "/help", label: "Help" },
];

export function SiteHeader() {
  const pathname = usePathname();
  return (
    <header className="site-header">
      <div className="container bar">
        <Link href="/" className="brand" aria-label="LedgerBull home">
          <Logo />
          LedgerBull
        </Link>
        <nav aria-label="Main" className="nav">
          {links.map((link) => {
            const active = link.href === "/" ? pathname === "/" : pathname.startsWith(link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                className="ledger-rule ledger-rule-draw"
                aria-current={active ? "page" : undefined}
              >
                {link.label}
              </Link>
            );
          })}
          <a className="btn btn-primary" href="https://github.com/dylan1011/LedgerBull" style={{ marginLeft: 8 }}>
            GitHub
          </a>
        </nav>
      </div>
    </header>
  );
}
