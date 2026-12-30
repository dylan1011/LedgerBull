"use client";

import { useId, useState, type FormEvent } from "react";
import { changePassword, passwordProblem, sessionExpiresAt, updateProfile, type PublicUser, type UserPrefs } from "../auth";
import { SYMBOLS, engine } from "../engine";
import { fmtDateTime, fmtSignedUsd, fmtUsd, trendClass } from "../format";
import type { Symbol } from "../types";
import { useMarket } from "../useMarket";
import { Icon } from "./Icon";

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase() || "U";

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div>
        <p className="font-semibold">{label}</p>
        <p className="text-xs text-tx-muted">{hint}</p>
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={`relative h-7 w-12 shrink-0 rounded-full border-0 transition-colors ${checked ? "bg-tx-primary" : "bg-tx-surface2"}`} style={checked ? undefined : { boxShadow: "inset 0 0 0 1px var(--tx-border)" }}>
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all ${checked ? "left-6" : "left-1"}`} />
      </button>
    </div>
  );
}

export function ProfilePage({ user, onUserChange, onLogout, onDelete }: { user: PublicUser; onUserChange: (u: PublicUser) => void; onLogout: () => void; onDelete: () => void }) {
  const m = useMarket();
  const id = useId();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [infoErr, setInfoErr] = useState<{ name?: string; email?: string }>({});
  const [infoMsg, setInfoMsg] = useState("");
  const [prefMsg, setPrefMsg] = useState("");
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [pwErr, setPwErr] = useState("");
  const [pwMsg, setPwMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const t = engine.totals();
  const filled = m.orders.filter((o) => o.status === "FILLED").length;
  const rejected = m.orders.filter((o) => o.status === "REJECTED").length;

  const saveInfo = (e: FormEvent) => {
    e.preventDefault();
    const r = updateProfile(user.id, { name, email });
    if (!r.ok) {
      setInfoErr(r.field === "email" ? { email: r.message } : { name: r.message });
      setInfoMsg("");
      return;
    }
    setInfoErr({});
    setInfoMsg("Profile saved.");
    onUserChange(r.user);
  };

  const setPref = (patch: Partial<UserPrefs>) => {
    const r = updateProfile(user.id, { prefs: patch });
    if (r.ok) {
      onUserChange(r.user);
      setPrefMsg("Preferences saved.");
    }
  };

  const savePw = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setPwMsg("");
    if (!cur) return setPwErr("Enter your current password.");
    const p = passwordProblem(next);
    if (p) return setPwErr(p);
    setBusy(true);
    try {
      const r = await changePassword(user.id, cur, next);
      if (!r.ok) {
        setPwErr(r.message);
        return;
      }
      setPwErr("");
      setCur("");
      setNext("");
      setPwMsg("Password updated. Your session was renewed.");
      onUserChange(r.user);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-labelledby="prof-h" className="space-y-6" id="profile">
      <div className="tx-card flex flex-wrap items-center gap-4 p-5">
        <span className="grid h-16 w-16 shrink-0 place-items-center rounded-full bg-tx-primary text-xl font-bold text-white" aria-hidden="true">
          {initials(user.name)}
        </span>
        <div className="min-w-0 flex-1">
          <h1 id="prof-h" className="truncate text-2xl font-bold">
            {user.name}
          </h1>
          <p className="truncate text-sm text-tx-muted">{user.email}</p>
          <p className="mt-1 text-xs text-tx-muted num">
            {user.accountId} · member since {new Date(user.createdAt).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
          </p>
        </div>
        <button type="button" className="tx-btn" onClick={onLogout}>
          <Icon name="power" size={16} /> Log out
        </button>
      </div>

      <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Account value", fmtUsd(t.equity), ""],
          ["Realized P&L", fmtSignedUsd(t.realized), trendClass(t.realized)],
          ["Filled orders", String(filled), ""],
          ["Rejected orders", String(rejected), rejected ? "text-tx-down" : ""],
        ].map(([k, v, c]) => (
          <div key={k} className="rounded-xl bg-tx-surface px-3 py-2.5">
            <dt className="text-xs font-semibold text-tx-muted">{k}</dt>
            <dd className={`mt-0.5 text-lg font-bold num ${c}`}>{v}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-6 xl:grid-cols-2">
        <form className="tx-card p-5" noValidate onSubmit={saveInfo}>
          <h2 className="text-lg font-bold">Personal details</h2>
          <div className="mt-4 space-y-3">
            <div>
              <label htmlFor={id + "n"} className="mb-1 block text-sm font-semibold">
                Full name
              </label>
              <input id={id + "n"} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} autoComplete="name" className="tx-input" aria-invalid={!!infoErr.name} aria-describedby={id + "ne"} />
              <p id={id + "ne"} className="mt-1 min-h-4 text-xs font-semibold text-tx-down">
                {infoErr.name}
              </p>
            </div>
            <div>
              <label htmlFor={id + "e"} className="mb-1 block text-sm font-semibold">
                Email
              </label>
              <input id={id + "e"} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" className="tx-input" aria-invalid={!!infoErr.email} aria-describedby={id + "ee"} />
              <p id={id + "ee"} className="mt-1 min-h-4 text-xs font-semibold text-tx-down">
                {infoErr.email}
              </p>
            </div>
          </div>
          <div className="mt-2 flex items-center gap-3">
            <button type="submit" className="tx-btn tx-btn-primary">
              Save details
            </button>
            <p className="text-sm text-tx-up" role="status">
              {infoMsg}
            </p>
          </div>
        </form>

        <div className="tx-card p-5">
          <h2 className="text-lg font-bold">Trading preferences</h2>
          <div className="mt-3">
            <label htmlFor={id + "d"} className="mb-1 block text-sm font-semibold">
              Default asset in the order ticket
            </label>
            <select id={id + "d"} value={user.prefs.defaultSymbol} onChange={(e) => setPref({ defaultSymbol: e.target.value as Symbol })} className="tx-input">
              {SYMBOLS.map((s) => (
                <option key={s} value={s}>
                  {engine.asset(s).name} ({s})
                </option>
              ))}
            </select>
          </div>
          <div className="mt-2 divide-y divide-[var(--tx-border)]">
            <Toggle label="Review every order" hint="Show the receipt and risk checks before an order is sent." checked={user.prefs.confirmOrders} onChange={(v) => setPref({ confirmOrders: v })} />
            <Toggle label="Fill notifications" hint="A message when an order or recurring buy fills." checked={user.prefs.notifyFills} onChange={(v) => setPref({ notifyFills: v })} />
            <Toggle label="Risk alerts" hint="A message when a kill switch trips." checked={user.prefs.notifyRisk} onChange={(v) => setPref({ notifyRisk: v })} />
          </div>
          <p className="mt-1 text-sm text-tx-up" role="status">
            {prefMsg}
          </p>
        </div>

        <div className="tx-card p-5">
          <h2 className="text-lg font-bold">Security</h2>
          <dl className="mt-3 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-tx-muted">Password</dt>
            <dd className="font-semibold">Stored as a salted PBKDF2-SHA256 hash, never as text</dd>
            <dt className="text-tx-muted">Session</dt>
            <dd className="font-semibold num">Ends {fmtDateTime(Math.max(sessionExpiresAt(), m.now))} if idle (30 min)</dd>
            <dt className="text-tx-muted">Lockout</dt>
            <dd className="font-semibold">5 wrong passwords lock the account for 60 seconds</dd>
          </dl>
          <form className="mt-4 space-y-3" noValidate onSubmit={savePw}>
            <h3 className="text-sm font-bold">Change password</h3>
            <div>
              <label htmlFor={id + "c"} className="mb-1 block text-sm font-semibold">
                Current password
              </label>
              <input id={id + "c"} type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" className="tx-input" aria-describedby={id + "pe"} />
            </div>
            <div>
              <label htmlFor={id + "p"} className="mb-1 block text-sm font-semibold">
                New password
              </label>
              <input id={id + "p"} type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" className="tx-input" aria-describedby={id + "pe"} />
              <p className="mt-1 text-xs text-tx-muted">8+ characters with a letter and a number.</p>
            </div>
            <p id={id + "pe"} className="min-h-4 text-xs font-semibold text-tx-down" role="alert">
              {pwErr}
            </p>
            <div className="flex items-center gap-3">
              <button type="submit" disabled={busy} className="tx-btn tx-btn-primary">
                {busy ? "Updating…" : "Update password"}
              </button>
              <p className="text-sm text-tx-up" role="status">
                {pwMsg}
              </p>
            </div>
          </form>
        </div>

        <div className="tx-card overflow-hidden">
          <h2 className="px-5 pt-5 text-lg font-bold">Sign-in history</h2>
          <div className="tx-scroll mt-3 max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Recent sign-ins on this browser</caption>
              <thead className="text-left text-xs text-tx-muted">
                <tr>
                  <th scope="col" className="px-5 py-2 font-semibold">
                    Time
                  </th>
                  <th scope="col" className="px-3 py-2 font-semibold">
                    Result
                  </th>
                  <th scope="col" className="px-5 py-2 font-semibold">
                    Detail
                  </th>
                </tr>
              </thead>
              <tbody>
                {user.logins.map((l, i) => (
                  <tr key={l.t + ":" + i} className="border-t border-tx-line">
                    <td className="whitespace-nowrap px-5 py-2 text-tx-muted num">{fmtDateTime(l.t)}</td>
                    <td className="px-3 py-2">
                      <span className={`tx-badge ${l.ok ? "bg-tx-up-tint text-tx-up" : "bg-tx-down-tint text-tx-down"}`}>{l.ok ? "OK" : "Failed"}</span>
                    </td>
                    <td className="px-5 py-2">{l.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <div className="tx-card flex flex-wrap items-center justify-between gap-3 p-5" style={{ borderColor: "color-mix(in srgb, var(--tx-down) 35%, var(--tx-border))" }}>
        <div>
          <h2 className="text-lg font-bold">Delete account</h2>
          <p className="text-sm text-tx-muted">Removes this login and its orders, holdings and history from this browser. This cannot be undone.</p>
        </div>
        {confirmDelete ? (
          <div className="flex gap-2">
            <button type="button" className="tx-btn" onClick={() => setConfirmDelete(false)}>
              Keep account
            </button>
            <button type="button" className="tx-btn tx-btn-down" onClick={onDelete}>
              Delete for good
            </button>
          </div>
        ) : (
          <button type="button" className="tx-btn" onClick={() => setConfirmDelete(true)}>
            <Icon name="trash" size={16} /> Delete account
          </button>
        )}
      </div>
    </section>
  );
}
