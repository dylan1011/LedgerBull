"use client";

import { useEffect, useRef, useState } from "react";
import { engine } from "../engine";
import { fmtPct, fmtSignedUsd, fmtUsd, trendClass } from "../format";
import type { PublicUser } from "../auth";
import type { Theme } from "../types";
import { useMarket } from "../useMarket";
import { Icon } from "./Icon";
import { initials } from "./ProfilePage";

export const SECTIONS = [
  { id: "portfolio", label: "Portfolio" },
  { id: "markets", label: "Markets" },
  { id: "signals", label: "AI signals" },
  { id: "activity", label: "Activity" },
  { id: "risk", label: "Risk" },
] as const;

export function Logo() {
  return (
    <svg width="30" height="30" viewBox="0 0 40 40" aria-hidden="true">
      <rect width="40" height="40" rx="10" fill="#1D4F9C" />
      <path d="M13.5 15C8.5 15 5.5 11 5.5 5.5C8.5 9 11.5 10.2 15.5 11Z M26.5 15C31.5 15 34.5 11 34.5 5.5C31.5 9 28.5 10.2 24.5 11Z" fill="#F0795A" />
      <path d="M10.5 11.5H29.5L26.5 30.5Q20 35.5 13.5 30.5Z" fill="#fff" />
      <polyline points="14.5,26 18,22.2 21,24.4 25.5,17.5" fill="none" stroke="#1D4F9C" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function MarketStatus({ compact = false }: { compact?: boolean }) {
  const m = useMarket();
  const feedUp = m.circuits.find((c) => c.service === "marketData")?.up ?? true;
  return (
    <div className="flex items-center gap-2 text-xs font-semibold" aria-label="Market status">
      <span className={`tx-badge ${feedUp ? "bg-tx-up-tint text-tx-up" : "bg-tx-warn-tint text-tx-warn"}`}>
        <span className="relative flex h-2 w-2">
          {feedUp && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-60" />}
          <span className="relative inline-flex h-2 w-2 rounded-full bg-current" />
        </span>
        {feedUp ? "Crypto 24/7 · Live" : "Crypto feed stale"}
      </span>
      {!compact && (
        <span className={`tx-badge ${m.usMarketOpen ? "bg-tx-primary-tint text-tx-primary-ink" : "bg-tx-surface2 text-tx-muted"}`} title="US stock market regular hours, 9:30 to 16:00 New York time">
          US market {m.usMarketOpen ? "open" : "closed"}
        </span>
      )}
    </div>
  );
}

function PortfolioPill() {
  useMarket();
  const t = engine.totals();
  return (
    <a href="#portfolio" className="hidden shrink-0 items-center gap-2 whitespace-nowrap rounded-full border border-tx-line px-3 py-1.5 text-sm no-underline lg:flex xl:hidden 2xl:flex" aria-label={`Account value ${fmtUsd(t.equity)}, today ${fmtSignedUsd(t.dayChange)}`}>
      <Icon name="wallet" size={16} className="text-tx-muted" />
      <span className="font-bold num">{fmtUsd(t.equity)}</span>
      <span className={`font-semibold num ${trendClass(t.dayChange)}`}>{fmtPct(t.dayChangePct)}</span>
    </a>
  );
}

interface NavProps {
  user: PublicUser;
  theme: Theme;
  onToggleTheme: () => void;
  onOpenPalette: () => void;
  onNavigate: (section: string) => void;
  onProfile: () => void;
  onLearn: () => void;
  onLogout: () => void;
  view: "home" | "profile" | "learn";
}

function AccountMenu({ user, theme, onToggleTheme, onProfile, onLearn, onLogout }: Pick<NavProps, "user" | "theme" | "onToggleTheme" | "onProfile" | "onLearn" | "onLogout">) {
  const m = useMarket();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const t = engine.totals();
  const bp = engine.buyingPower();
  return (
    <div className="relative" ref={box} data-tour="account">
      <button type="button" className="tx-btn !px-2 md:!px-3" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="grid h-7 w-7 place-items-center rounded-full bg-tx-primary text-xs font-bold text-white" aria-hidden="true">
          {initials(user.name)}
        </span>
        <span className="hidden max-w-[120px] truncate text-sm md:inline">{user.name.split(" ")[0]}</span>
        <span className="sr-only">Account menu for {user.name}</span>
        <Icon name="chevronDown" size={16} className="hidden md:block" />
      </button>
      {open && (
        <div role="menu" aria-label="Account" className="tx-card absolute right-0 top-12 z-40 w-72 p-2" style={{ boxShadow: "var(--tx-shadow)" }}>
          <div className="px-3 py-2">
            <div className="truncate font-bold">{user.name}</div>
            <div className="truncate text-xs text-tx-muted">{user.email}</div>
            <div className="text-xs text-tx-muted num">{m.accountId} · paper money</div>
          </div>
          <dl className="mx-1 my-1 grid grid-cols-2 gap-2 rounded-xl bg-tx-surface p-3 text-sm num">
            <dt className="text-tx-muted">Account value</dt>
            <dd className="text-right font-semibold">{fmtUsd(t.equity)}</dd>
            <dt className="text-tx-muted">Cash</dt>
            <dd className="text-right font-semibold">{fmtUsd(t.cash)}</dd>
            <dt className="text-tx-muted">Buying power</dt>
            <dd className="text-right font-semibold">{fmtUsd(bp)}</dd>
            <dt className="text-tx-muted">Crypto</dt>
            <dd className="text-right font-semibold">{fmtUsd(t.invested)}</dd>
          </dl>
          <button
            role="menuitem"
            type="button"
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-tx-surface"
            onClick={() => {
              setOpen(false);
              onProfile();
            }}
          >
            <Icon name="user" size={16} /> Profile and settings
          </button>
          <button
            role="menuitem"
            type="button"
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-tx-surface"
            onClick={() => {
              setOpen(false);
              onLearn();
            }}
          >
            <Icon name="info" size={16} /> Learn, help and tour
          </button>
          <button role="menuitem" type="button" className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-tx-surface" onClick={() => engine.addFunds(10_000)}>
            <Icon name="plus" size={16} /> Add $10,000 demo funds
          </button>
          <button role="menuitem" type="button" className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-tx-surface" onClick={onToggleTheme}>
            <Icon name={theme === "dark" ? "sun" : "moon"} size={16} /> {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
          <button
            role="menuitem"
            type="button"
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-tx-surface"
            onClick={() => {
              setOpen(false);
              engine.reset();
            }}
          >
            <Icon name="refresh" size={16} /> Reset demo account
          </button>
          <div className="my-1 border-t border-tx-line" />
          <button
            role="menuitem"
            type="button"
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left font-semibold text-tx-down hover:bg-tx-down-tint"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
          >
            <Icon name="power" size={16} /> Log out
          </button>
        </div>
      )}
    </div>
  );
}

export function TopNav({ user, theme, onToggleTheme, onOpenPalette, onNavigate, onProfile, onLearn, onLogout, view }: NavProps) {
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    const mq = window.matchMedia("(min-width: 1280px)");
    const onWide = () => mq.matches && setMenu(false);
    document.addEventListener("keydown", onKey);
    mq.addEventListener("change", onWide);
    return () => {
      document.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onWide);
    };
  }, [menu]);

  return (
    <header className="sticky top-0 z-30 border-b border-tx-line" style={{ background: "color-mix(in srgb, var(--tx-bg) 88%, transparent)", backdropFilter: "saturate(1.4) blur(10px)" }}>
      <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-3 px-4 md:px-6">
        <a
          href="#portfolio"
          onClick={(e) => {
            e.preventDefault();
            onNavigate("portfolio");
          }}
          className="flex shrink-0 items-center gap-2.5 no-underline"
          aria-label="LedgerBull home"
        >
          <Logo />
          <span className="text-lg font-extrabold tracking-tight">LedgerBull</span>
        </a>
        <nav aria-label="Sections" className="ml-2 hidden items-center gap-4 whitespace-nowrap xl:flex 2xl:ml-4 2xl:gap-6">
          {SECTIONS.map((s) => (
            <a
              key={s.id}
              href={`#${s.id}`}
              onClick={(e) => {
                e.preventDefault();
                onNavigate(s.id);
              }}
              className="text-sm font-semibold text-tx-muted no-underline hover:text-tx-ink"
            >
              {s.label}
            </a>
          ))}
          <a
            href="#learn"
            aria-current={view === "learn" ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              onLearn();
            }}
            className={`text-sm font-semibold no-underline hover:text-tx-ink ${view === "learn" ? "text-tx-ink" : "text-tx-muted"}`}
          >
            Learn
          </a>
          <a
            href="#profile"
            aria-current={view === "profile" ? "page" : undefined}
            onClick={(e) => {
              e.preventDefault();
              onProfile();
            }}
            className={`text-sm font-semibold no-underline hover:text-tx-ink ${view === "profile" ? "text-tx-ink" : "text-tx-muted"}`}
          >
            Profile
          </a>
        </nav>
        <button type="button" onClick={onOpenPalette} className="ml-auto flex h-10 min-w-0 items-center gap-2 rounded-full border border-tx-line bg-tx-surface px-3 text-sm text-tx-muted hover:border-tx-muted md:w-56 xl:ml-auto xl:w-48 xl:shrink-0 2xl:w-64" aria-label="Search assets (Command K)">
          <Icon name="search" size={16} />
          <span className="hidden truncate sm:inline">Search assets</span>
          <kbd className="ml-auto hidden rounded border border-tx-line bg-tx-bg px-1.5 text-[11px] font-semibold md:inline">⌘K</kbd>
        </button>
        <PortfolioPill />
        <button type="button" className="tx-btn hidden !px-2.5 md:inline-flex" onClick={onToggleTheme} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
          <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
        </button>
        <AccountMenu user={user} theme={theme} onToggleTheme={onToggleTheme} onProfile={onProfile} onLearn={onLearn} onLogout={onLogout} />
        <button type="button" className="tx-btn !px-2.5 xl:hidden" aria-expanded={menu} aria-controls="tx-mobile-menu" aria-label={menu ? "Close menu" : "Open menu"} onClick={() => setMenu((v) => !v)}>
          <Icon name={menu ? "x" : "menu"} size={20} />
        </button>
      </div>
      {menu && (
        <div id="tx-mobile-menu" className="border-t border-tx-line bg-tx-bg px-4 pb-4 pt-2 xl:hidden">
          <nav aria-label="Sections" className="flex flex-col">
            {SECTIONS.map((s) => (
              <a
                key={s.id}
                href={`#${s.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  setMenu(false);
                  onNavigate(s.id);
                }}
                className="rounded-lg px-2 py-3 text-base font-semibold text-tx-ink no-underline hover:bg-tx-surface"
              >
                {s.label}
              </a>
            ))}
            <a
              href="#learn"
              onClick={(e) => {
                e.preventDefault();
                setMenu(false);
                onLearn();
              }}
              className="rounded-lg px-2 py-3 text-base font-semibold text-tx-ink no-underline hover:bg-tx-surface"
            >
              Learn and help
            </a>
            <a
              href="#profile"
              onClick={(e) => {
                e.preventDefault();
                setMenu(false);
                onProfile();
              }}
              className="rounded-lg px-2 py-3 text-base font-semibold text-tx-ink no-underline hover:bg-tx-surface"
            >
              Profile
            </a>
          </nav>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-tx-line pt-3">
            <MarketStatus />
            <div className="flex gap-2">
              <button type="button" className="tx-btn" onClick={onToggleTheme}>
                <Icon name={theme === "dark" ? "sun" : "moon"} size={16} /> {theme === "dark" ? "Light" : "Dark"}
              </button>
              <button
                type="button"
                className="tx-btn text-tx-down"
                onClick={() => {
                  setMenu(false);
                  onLogout();
                }}
              >
                <Icon name="power" size={16} /> Log out
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
