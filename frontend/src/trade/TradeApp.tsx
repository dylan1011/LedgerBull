"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { currentUser, deleteUser, loadAccountData, logOut, saveAccountData, sessionExpiresAt, touchSession, type PublicUser } from "./auth";
import { ActivityLedger } from "./components/ActivityLedger";
import { AuthScreen } from "./components/AuthScreen";
import { AssetPanel, PortfolioHero } from "./components/ChartPanel";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { Icon } from "./components/Icon";
import { OrderWidget } from "./components/OrderWidget";
import { ProfilePage } from "./components/ProfilePage";
import { LearnPage } from "./components/LearnPage";
import { Holdings, RiskPanel } from "./components/RiskPanel";
import { SignalsPanel } from "./components/SignalsPanel";
import { Tour } from "./components/Tour";
import { Toasts } from "./components/Toasts";
import { MarketStatus, TopNav } from "./components/TopNav";
import { Watchlist } from "./components/Watchlist";
import { engine } from "./engine";
import type { Side, Symbol, Theme } from "./types";
import { useMarket } from "./useMarket";

const THEME_KEY = "ledgerbull.theme";
type View = "home" | "profile" | "learn";

function initialTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    /* storage can be blocked; fall back to the system setting */
  }
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

/** Load a user's saved account into the engine (or give them a fresh one). */
function openAccount(u: PublicUser, opts: { isNew: boolean; sample: boolean }) {
  const saved = opts.isNew ? null : loadAccountData(u.id);
  engine.loadAccount(saved, { accountId: u.accountId, sample: opts.sample });
  engine.setNotifyPrefs({ fills: u.prefs.notifyFills, risk: u.prefs.notifyRisk });
  if (!saved) saveAccountData(u.id, engine.exportAccount());
}

function restoreUser(): PublicUser | null {
  const u = currentUser();
  if (u) openAccount(u, { isNew: false, sample: true });
  return u;
}

function Skeleton() {
  return (
    <div className="mx-auto grid max-w-[1440px] grid-cols-1 gap-6 px-4 py-6 md:px-6 lg:grid-cols-[minmax(0,1fr)_380px]" aria-busy="true" aria-label="Connecting to the market feed">
      <div className="space-y-4">
        <div className="tx-skel h-4 w-32" />
        <div className="tx-skel h-12 w-72" />
        <div className="tx-skel h-4 w-48" />
        <div className="tx-skel h-[260px] w-full" />
        <div className="grid grid-cols-4 gap-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="tx-skel h-16" />
          ))}
        </div>
        <div className="tx-skel h-72 w-full" />
      </div>
      <div className="tx-skel h-[520px]" />
    </div>
  );
}

export default function TradeApp() {
  const m = useMarket();
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [user, setUser] = useState<PublicUser | null>(restoreUser);
  const [authNotice, setAuthNotice] = useState("");
  const [authKey, setAuthKey] = useState(0);
  const [view, setView] = useState<View>("home");
  const [selected, setSelected] = useState<Symbol | null>(null);
  const [ticket, setTicket] = useState<{ symbol: Symbol; side: Side; nonce: number }>(() => ({ symbol: currentUser()?.prefs.defaultSymbol ?? "BTC", side: "BUY", nonce: 0 }));
  const [palette, setPalette] = useState(false);
  const [tour, setTour] = useState(false);
  const [tourOffer, setTourOffer] = useState(false);

  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next: Theme = t === "dark" ? "light" : "dark";
      try {
        window.localStorage.setItem(THEME_KEY, next);
      } catch {
        /* not saved; the toggle still works for this visit */
      }
      return next;
    });
  }, []);

  const signOut = useCallback((notice: string) => {
    const u = currentUser();
    if (u) saveAccountData(u.id, engine.exportAccount());
    logOut();
    setUser(null);
    setView("home");
    setSelected(null);
    setPalette(false);
    setTour(false);
    setTourOffer(false);
    setAuthNotice(notice);
    setAuthKey((k) => k + 1);
    window.scrollTo({ top: 0 });
  }, []);

  const onAuthed = useCallback((u: PublicUser, opts: { isNew: boolean; sample: boolean }) => {
    openAccount(u, opts);
    setUser(u);
    setView("home");
    setSelected(null);
    setTicket((t) => ({ symbol: u.prefs.defaultSymbol, side: "BUY", nonce: t.nonce + 1 }));
    setTourOffer(opts.isNew);
    engine.notify(
      "success",
      opts.isNew ? `Welcome, ${u.name.split(" ")[0]}` : `Welcome back, ${u.name.split(" ")[0]}`,
      opts.isNew ? (opts.sample ? "Your sample portfolio is ready." : "You have $100,000 of demo cash.") : "Your account picked up where you left it.",
    );
    window.scrollTo({ top: 0 });
  }, []);

  const onUserChange = useCallback((u: PublicUser) => {
    setUser(u);
    engine.setNotifyPrefs({ fills: u.prefs.notifyFills, risk: u.prefs.notifyRisk });
  }, []);

  // Save the signed-in user's account a moment after each change.
  useEffect(() => {
    if (!user) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = engine.subscribe(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        saveAccountData(user.id, engine.exportAccount());
      }, 2000);
    });
    const flush = () => saveAccountData(user.id, engine.exportAccount());
    window.addEventListener("pagehide", flush);
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
      window.removeEventListener("pagehide", flush);
    };
  }, [user]);

  // Idle timeout: activity renews the session; 30 minutes without it logs out.
  useEffect(() => {
    if (!user) return;
    let last = 0;
    const onActivity = () => {
      const now = Date.now();
      if (now - last > 30_000) {
        last = now;
        touchSession();
      }
    };
    const check = setInterval(() => {
      if (sessionExpiresAt() < Date.now()) signOut("You were logged out after 30 minutes without activity.");
    }, 10_000);
    window.addEventListener("pointerdown", onActivity);
    window.addEventListener("keydown", onActivity);
    return () => {
      clearInterval(check);
      window.removeEventListener("pointerdown", onActivity);
      window.removeEventListener("keydown", onActivity);
    };
  }, [user, signOut]);

  const navigate = useCallback((id: string) => {
    setView("home");
    if (id === "portfolio") setSelected(null);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);

  const openProfile = useCallback(() => {
    setView("profile");
    setPalette(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const openLearn = useCallback(() => {
    setView("learn");
    setPalette(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const startTour = useCallback(() => {
    setView("home");
    setSelected(null);
    setPalette(false);
    setTourOffer(false);
    // wait one frame so the home screen is on the page before the tour measures it
    requestAnimationFrame(() => setTour(true));
  }, []);

  const goFromLearn = useCallback((id: string) => {
    if (id === "profile") {
      setView("profile");
      window.scrollTo({ top: 0 });
      return;
    }
    setView("home");
    if (id === "portfolio") setSelected(null);
    requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);

  const select = useCallback((s: Symbol) => {
    setView("home");
    setSelected(s);
    setTicket((t) => ({ symbol: s, side: t.side, nonce: t.nonce + 1 }));
    requestAnimationFrame(() => document.getElementById("portfolio")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }, []);

  const trade = useCallback((s: Symbol, side: Side) => {
    setTicket((t) => ({ symbol: s, side, nonce: t.nonce + 1 }));
    requestAnimationFrame(() => {
      const el = document.getElementById("trade");
      el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      (el?.querySelector("input[type=number]") as HTMLInputElement | null)?.focus({ preventScroll: true });
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      } else if (e.key === "/" && !typing) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [user]);

  const actions = useMemo<PaletteAction[]>(
    () => [
      { id: "theme", label: "Toggle light or dark mode", hint: "Theme", icon: "moon", run: toggleTheme },
      { id: "portfolio", label: "Go to portfolio", hint: "Account value and holdings", icon: "wallet", run: () => navigate("portfolio") },
      { id: "markets", label: "Go to markets", hint: "Watchlist and all assets", icon: "lineChart", run: () => navigate("markets") },
      { id: "signals", label: "Go to AI signals", hint: "Buy, sell or hold, with reasons", icon: "zap", run: () => navigate("signals") },
      { id: "learn", label: "Learn how to trade", hint: "Guide, order types, glossary, FAQ", icon: "info", run: openLearn },
      { id: "tour", label: "Start the guided tour", hint: "A 7-step walk around the screen", icon: "play", run: startTour },
      { id: "activity", label: "Go to activity", hint: "Open orders, fills, recurring, statement", icon: "repeat", run: () => navigate("activity") },
      { id: "risk", label: "Go to risk and system health", hint: "Kill switch and circuit breakers", icon: "shield", run: () => navigate("risk") },
      { id: "profile", label: "Open profile and settings", hint: "Details, preferences, password, sign-ins", icon: "user", run: openProfile },
      { id: "funds", label: "Add $10,000 demo funds", hint: "Wallet", icon: "plus", run: () => engine.addFunds(10_000) },
      { id: "reset", label: "Reset demo account", hint: "Fresh prices and sample history", icon: "refresh", run: () => engine.reset() },
      { id: "logout", label: "Log out", hint: "End this session", icon: "power", run: () => signOut("You are logged out.") },
    ],
    [toggleTheme, navigate, openProfile, openLearn, startTour, signOut],
  );

  if (!user) {
    return (
      <div className="lbt" data-theme={theme}>
        <AuthScreen key={authKey} onAuthed={onAuthed} notice={authNotice} theme={theme} onToggleTheme={toggleTheme} />
        <Toasts />
      </div>
    );
  }

  return (
    <div className="lbt" data-theme={theme}>
      <a href="#trade" className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-tx-bg focus:px-3 focus:py-2">
        Skip to order ticket
      </a>
      <TopNav
        user={user}
        view={view}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenPalette={() => setPalette(true)}
        onNavigate={navigate}
        onProfile={openProfile}
        onLearn={openLearn}
        onLogout={() => signOut("You are logged out.")}
      />
      {m.version === 0 ? (
        <Skeleton />
      ) : view === "learn" ? (
        <main className="mx-auto max-w-[1280px] px-4 py-6 md:px-6">
          <button type="button" onClick={() => navigate("portfolio")} className="mb-4 inline-flex items-center gap-1 text-sm font-semibold text-tx-muted hover:text-tx-ink">
            <Icon name="chevronLeft" size={16} /> Back to trading
          </button>
          <LearnPage onStartTour={startTour} onGo={goFromLearn} />
        </main>
      ) : view === "profile" ? (
        <main className="mx-auto max-w-[1100px] px-4 py-6 md:px-6">
          <button type="button" onClick={() => navigate("portfolio")} className="mb-4 inline-flex items-center gap-1 text-sm font-semibold text-tx-muted hover:text-tx-ink">
            <Icon name="chevronLeft" size={16} /> Back to trading
          </button>
          <ProfilePage
            key={user.id}
            user={user}
            onUserChange={onUserChange}
            onLogout={() => signOut("You are logged out.")}
            onDelete={() => {
              deleteUser(user.id);
              signOut("Your account was deleted from this browser.");
            }}
          />
        </main>
      ) : (
        <>
          {tourOffer && (
            <div className="mx-auto max-w-[1440px] px-4 pt-6 md:px-6">
              <div className="tx-card flex flex-wrap items-center gap-3 p-4" role="status">
                <span className="grid h-10 w-10 place-items-center rounded-full bg-tx-primary-tint text-tx-primary-ink">
                  <Icon name="info" size={18} />
                </span>
                <div className="min-w-0 flex-1 basis-64">
                  <p className="font-bold">New here? Take the 1-minute tour.</p>
                  <p className="text-sm text-tx-muted">It points at each part of the screen. The Learn page has the full guide with animations.</p>
                </div>
                <button type="button" className="tx-btn" onClick={openLearn}>
                  Open Learn
                </button>
                <button type="button" className="tx-btn tx-btn-primary" onClick={startTour}>
                  Start tour
                </button>
                <button type="button" className="grid h-9 w-9 place-items-center rounded-full text-tx-muted hover:bg-tx-surface" onClick={() => setTourOffer(false)} aria-label="Dismiss">
                  <Icon name="x" size={16} />
                </button>
              </div>
            </div>
          )}
          <main className="mx-auto grid max-w-[1440px] grid-cols-1 gap-6 px-4 py-6 md:px-6 lg:grid-cols-[minmax(0,1fr)_380px]">
            <div className="min-w-0 lg:col-start-1">{selected ? <AssetPanel symbol={selected} onBack={() => setSelected(null)} onTrade={trade} /> : <PortfolioHero />}</div>
            <aside className="lg:sticky lg:top-20 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-start" aria-label="Trade">
              <OrderWidget key={ticket.nonce} initialSymbol={ticket.symbol} initialSide={ticket.side} confirm={user.prefs.confirmOrders} />
              <div className="mt-3 flex justify-center">
                <MarketStatus />
              </div>
            </aside>
            <div className="min-w-0 space-y-6 lg:col-start-1">
              {!selected && <Holdings onSelect={select} />}
              <Watchlist selected={selected} onSelect={select} onTrade={trade} />
              <SignalsPanel onTrade={trade} />
              <ActivityLedger />
              <RiskPanel />
              <footer className="flex flex-wrap items-center justify-between gap-2 pb-16 pt-2 text-xs text-tx-muted lg:pb-4">
                <span>LedgerBull · paper trading on simulated prices. No real money moves.</span>
                <span className="flex items-center gap-1">
                  <Icon name="command" size={12} /> Press ⌘K or / to search
                </span>
              </footer>
            </div>
          </main>
        </>
      )}
      {view === "home" && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-tx-line bg-tx-bg p-3 lg:hidden">
          <button type="button" className="tx-btn tx-btn-primary w-full !min-h-12" onClick={() => trade(selected ?? ticket.symbol, "BUY")}>
            Trade {selected ?? ticket.symbol}
          </button>
        </div>
      )}
      <Toasts />
      <Tour open={tour} onClose={() => setTour(false)} />
      <CommandPalette open={palette} onClose={() => setPalette(false)} onSelectAsset={select} onTrade={trade} actions={actions} />
    </div>
  );
}
