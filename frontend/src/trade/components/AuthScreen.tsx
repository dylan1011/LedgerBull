"use client";

import { useId, useState, type FormEvent } from "react";
import { DEMO_EMAIL, DEMO_PASSWORD, emailOk, logIn, logInDemo, passwordProblem, signUp, storageIsPersistent, type PublicUser } from "../auth";
import { fmtPct, fmtUsd } from "../format";
import type { Theme } from "../types";
import { useMarket } from "../useMarket";
import { Sparkline } from "./Charts";
import { CoinBadge, Icon } from "./Icon";
import { Logo } from "./TopNav";

type Mode = "login" | "signup";

function Field({
  id,
  label,
  type = "text",
  value,
  onChange,
  error,
  hint,
  autoComplete,
  reveal,
}: {
  id: string;
  label: string;
  type?: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  hint?: string;
  autoComplete?: string;
  reveal?: boolean;
}) {
  const [show, setShow] = useState(false);
  const isPw = type === "password";
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm font-semibold">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          type={isPw && show ? "text" : type}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          className={`tx-input ${isPw && reveal ? "pr-16" : ""}`}
          aria-invalid={!!error}
          aria-describedby={`${id}-e${hint ? ` ${id}-h` : ""}`}
        />
        {isPw && reveal && (
          <button type="button" onClick={() => setShow((v) => !v)} className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md px-2 py-1 text-xs font-semibold text-tx-primary-ink" aria-label={show ? "Hide password" : "Show password"}>
            {show ? "Hide" : "Show"}
          </button>
        )}
      </div>
      {hint && (
        <p id={`${id}-h`} className="mt-1 text-xs text-tx-muted">
          {hint}
        </p>
      )}
      <p id={`${id}-e`} className="mt-1 min-h-4 text-xs font-semibold text-tx-down">
        {error}
      </p>
    </div>
  );
}

export function AuthScreen({ onAuthed, notice, theme, onToggleTheme }: { onAuthed: (u: PublicUser, opts: { isNew: boolean; sample: boolean }) => void; notice?: string; theme: Theme; onToggleTheme: () => void }) {
  const m = useMarket();
  const [mode, setMode] = useState<Mode>("login");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(notice ?? "");
  const [errs, setErrs] = useState<Record<string, string>>({});
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [sample, setSample] = useState(true);
  const [agree, setAgree] = useState(false);
  const id = useId();
  const persistent = storageIsPersistent();

  const switchMode = (next: Mode) => {
    setMode(next);
    setErrs({});
    setMsg("");
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const v: Record<string, string> = {};
    if (mode === "signup" && name.trim().length < 2) v.name = "Enter your name.";
    if (!emailOk(email)) v.email = "Enter a valid email.";
    if (mode === "login" && !pw) v.pw = "Enter your password.";
    if (mode === "signup") {
      const p = passwordProblem(pw);
      if (p) v.pw = p;
      if (pw !== pw2) v.pw2 = "Passwords do not match.";
      if (!agree) v.agree = "Please tick this box.";
    }
    setErrs(v);
    setMsg("");
    if (Object.keys(v).length) {
      document.getElementById(`${id}-${Object.keys(v)[0]}`)?.focus();
      return;
    }
    setBusy(true);
    try {
      const r = mode === "login" ? await logIn(email, pw) : await signUp({ name, email, password: pw });
      if (!r.ok) {
        if (r.field) setErrs({ [r.field === "password" ? "pw" : r.field]: r.message });
        else setMsg(r.message);
        return;
      }
      setPw("");
      setPw2("");
      onAuthed(r.user, { isNew: r.isNew, sample: mode === "signup" ? sample : true });
    } catch {
      setMsg("Could not check your password in this browser. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const demo = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await logInDemo();
      if (r.ok) onAuthed(r.user, { isNew: r.isNew, sample: true });
      else setMsg(r.message);
    } catch {
      setMsg("Could not open the demo account here. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const top = m.assets.slice(0, 4);

  return (
    <div className="grid min-h-screen lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      <section className="flex flex-col justify-between gap-10 px-6 py-8 md:px-12 md:py-12" style={{ background: "#0B0E11", color: "#EAECEF" }} aria-label="LedgerBull">
        <div className="flex items-center gap-2.5">
          <Logo />
          <span className="text-lg font-extrabold tracking-tight">LedgerBull</span>
        </div>
        <div>
          <h1 className="max-w-[14ch] text-4xl font-extrabold leading-tight tracking-tight md:text-5xl">Trade with a safety net that checks first.</h1>
          <p className="mt-4 max-w-[46ch] text-base" style={{ color: "#B7BDC6" }}>
            Live crypto prices, a matching engine, and risk checks before and after every trade. Paper money only.
          </p>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2" aria-label="Live prices">
          {top.map((a) => {
            const chg = ((a.price - a.open24h) / a.open24h) * 100;
            return (
              <li key={a.symbol} className="flex items-center gap-3 rounded-xl px-3 py-2.5" style={{ border: "1px solid #2B3139", background: "#161A1E" }}>
                <CoinBadge symbol={a.symbol} color={a.color} size={28} />
                <span className="min-w-0 flex-1">
                  <span className="block text-xs" style={{ color: "#929AA5" }}>
                    {a.name}
                  </span>
                  <span className="block font-bold num">{fmtUsd(a.price, true)}</span>
                </span>
                <span className="text-right">
                  <Sparkline data={a.spark} width={64} height={24} />
                  <span className="block text-xs font-semibold num" style={{ color: chg >= 0 ? "#2EBD85" : "#F6465D" }}>
                    {fmtPct(chg)}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
        <p className="text-xs" style={{ color: "#929AA5" }}>
          Demo app. Prices are simulated in your browser. Do not use a real password here.
        </p>
      </section>

      <section className="flex flex-col px-5 py-8 md:px-12">
        <div className="flex justify-end">
          <button type="button" className="tx-btn !px-2.5" onClick={onToggleTheme} aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}>
            <Icon name={theme === "dark" ? "sun" : "moon"} size={18} />
          </button>
        </div>
        <div className="mx-auto my-auto w-full max-w-[420px] py-8">
          <div role="tablist" aria-label="Log in or create account" className="flex gap-6 border-b border-tx-line">
            <button type="button" role="tab" aria-selected={mode === "login"} className="tx-tab" onClick={() => switchMode("login")}>
              Log in
            </button>
            <button type="button" role="tab" aria-selected={mode === "signup"} className="tx-tab" onClick={() => switchMode("signup")}>
              Create account
            </button>
          </div>

          <h2 className="mt-6 text-2xl font-bold">{mode === "login" ? "Welcome back" : "Create your account"}</h2>
          <p className="mt-1 text-sm text-tx-muted">{mode === "login" ? "Log in to your trading account." : "Every account gets the same platform and $100,000 of demo cash."}</p>

          <form className="mt-5 space-y-1" noValidate onSubmit={submit}>
            {mode === "signup" && <Field id={`${id}-name`} label="Full name" value={name} onChange={setName} error={errs.name} autoComplete="name" />}
            <Field id={`${id}-email`} label="Email" type="email" value={email} onChange={setEmail} error={errs.email} autoComplete={mode === "login" ? "username" : "email"} />
            <Field
              id={`${id}-pw`}
              label="Password"
              type="password"
              value={pw}
              onChange={setPw}
              error={errs.pw}
              reveal
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              hint={mode === "signup" ? "8+ characters with a letter and a number." : undefined}
            />
            {mode === "signup" && (
              <>
                <Field id={`${id}-pw2`} label="Confirm password" type="password" value={pw2} onChange={setPw2} error={errs.pw2} autoComplete="new-password" />
                <label className="flex items-start gap-2.5 py-1 text-sm">
                  <input type="checkbox" checked={sample} onChange={(e) => setSample(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--tx-primary)]" />
                  <span>
                    Start with a sample portfolio <span className="text-tx-muted">(about 200 days of history, open orders and recurring buys)</span>
                  </span>
                </label>
                <label className="flex items-start gap-2.5 py-1 text-sm">
                  <input id={`${id}-agree`} type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[var(--tx-primary)]" aria-describedby={`${id}-agree-e`} aria-invalid={!!errs.agree} />
                  <span>I understand this is a demo with simulated money.</span>
                </label>
                <p id={`${id}-agree-e`} className="min-h-4 text-xs font-semibold text-tx-down">
                  {errs.agree}
                </p>
              </>
            )}
            <button type="submit" disabled={busy} className="tx-btn tx-btn-primary mt-2 w-full !min-h-12">
              {busy ? "Checking…" : mode === "login" ? "Log in" : "Create account"}
            </button>
          </form>

          <p className="mt-3 min-h-5 text-sm font-semibold text-tx-down" role="alert">
            {msg}
          </p>

          <div className="my-4 flex items-center gap-3 text-xs text-tx-muted">
            <span className="h-px flex-1 bg-tx-line" /> or <span className="h-px flex-1 bg-tx-line" />
          </div>
          <button type="button" disabled={busy} onClick={demo} className="tx-btn w-full !min-h-12">
            <Icon name="zap" size={16} /> Try the demo account
          </button>
          <p className="mt-2 text-center text-xs text-tx-muted num">
            {DEMO_EMAIL} · {DEMO_PASSWORD}
          </p>

          <p className="mt-6 text-xs text-tx-muted">
            {mode === "login" ? (
              <>
                No account yet?{" "}
                <button type="button" className="font-semibold text-tx-primary-ink underline" onClick={() => switchMode("signup")}>
                  Create one
                </button>
                . Five wrong passwords lock the account for 60 seconds.
              </>
            ) : (
              <>
                Already have one?{" "}
                <button type="button" className="font-semibold text-tx-primary-ink underline" onClick={() => switchMode("login")}>
                  Log in
                </button>
                .
              </>
            )}{" "}
            {persistent ? "Accounts are saved in this browser only." : "This browser blocks storage, so accounts last for this visit only."}
          </p>
        </div>
      </section>
    </div>
  );
}
