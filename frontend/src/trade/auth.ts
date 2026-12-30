/* Demo accounts for the trading screen, kept in this browser only.
   Passwords are never stored: each user gets a random salt and a
   PBKDF2-SHA256 hash (150,000 rounds). Five wrong passwords lock the account
   for 60 seconds. A session ends after 30 minutes without activity.
   Every user gets the same app; only their account data differs. */

import type { AccountData } from "./engine";
import type { Symbol } from "./types";

export interface UserPrefs {
  defaultSymbol: Symbol;
  /** Show the review step before every order. */
  confirmOrders: boolean;
  notifyFills: boolean;
  notifyRisk: boolean;
}

export interface LoginEvent {
  t: number;
  ok: boolean;
  detail: string;
}

export interface User {
  id: string;
  accountId: string;
  name: string;
  email: string;
  salt: string;
  hash: string;
  createdAt: number;
  prefs: UserPrefs;
  failCount: number;
  lockUntil: number;
  logins: LoginEvent[];
}

export interface Session {
  userId: string;
  token: string;
  expiresAt: number;
}

export type PublicUser = Omit<User, "salt" | "hash" | "failCount" | "lockUntil">;

export const SESSION_MS = 30 * 60 * 1000;
const USERS_KEY = "ledgerbull.users";
const SESSION_KEY = "ledgerbull.session";
const acctKey = (id: string) => `ledgerbull.account.${id}`;

export const DEMO_EMAIL = "demo@ledgerbull.dev";
export const DEMO_PASSWORD = "Demo1234";

/* Storage can be blocked (private mode, sandboxed frames). Fall back to memory for this visit. */
const memory = new Map<string, string>();
function read(store: "local" | "session", key: string): string | null {
  try {
    return (store === "local" ? window.localStorage : window.sessionStorage).getItem(key);
  } catch {
    return memory.get(store + key) ?? null;
  }
}
function write(store: "local" | "session", key: string, value: string | null) {
  try {
    const s = store === "local" ? window.localStorage : window.sessionStorage;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    if (value === null) memory.delete(store + key);
    else memory.set(store + key, value);
  }
}

export function storageIsPersistent(): boolean {
  try {
    const k = "ledgerbull.probe";
    window.localStorage.setItem(k, "1");
    window.localStorage.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

function loadUsers(): User[] {
  try {
    const raw = read("local", USERS_KEY);
    const list = raw ? (JSON.parse(raw) as User[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function saveUsers(users: User[]) {
  write("local", USERS_KEY, JSON.stringify(users));
}

const toB64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashPassword(password: string, salt: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 150_000, hash: "SHA-256" }, key, 256);
  return toB64(bits);
}

/** Compares without stopping at the first different character. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const emailOk = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim());
export const passwordProblem = (p: string) => (p.length < 8 ? "Use at least 8 characters." : !/[A-Za-z]/.test(p) || !/\d/.test(p) ? "Use at least one letter and one number." : "");

function toPublic(u: User): PublicUser {
  return { id: u.id, accountId: u.accountId, name: u.name, email: u.email, createdAt: u.createdAt, prefs: u.prefs, logins: u.logins };
}

function newAccountId(): string {
  return "LB-" + (100000 + (parseInt(randomHex(3), 16) % 900000));
}

function startSession(u: User): Session {
  const s: Session = { userId: u.id, token: randomHex(24), expiresAt: Date.now() + SESSION_MS };
  write("session", SESSION_KEY, JSON.stringify(s));
  return s;
}

export function currentUser(): PublicUser | null {
  try {
    const raw = read("session", SESSION_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as Session;
    if (!s.token || s.expiresAt < Date.now()) {
      write("session", SESSION_KEY, null);
      return null;
    }
    const u = loadUsers().find((x) => x.id === s.userId);
    return u ? toPublic(u) : null;
  } catch {
    return null;
  }
}

/** Pushes the idle timeout out again. Returns false if the session already ended. */
export function touchSession(): boolean {
  try {
    const raw = read("session", SESSION_KEY);
    if (!raw) return false;
    const s = JSON.parse(raw) as Session;
    if (s.expiresAt < Date.now()) return false;
    write("session", SESSION_KEY, JSON.stringify({ ...s, expiresAt: Date.now() + SESSION_MS }));
    return true;
  } catch {
    return false;
  }
}

export function sessionExpiresAt(): number {
  try {
    const raw = read("session", SESSION_KEY);
    return raw ? (JSON.parse(raw) as Session).expiresAt : 0;
  } catch {
    return 0;
  }
}

export function logOut() {
  write("session", SESSION_KEY, null);
}

export type AuthResult = { ok: true; user: PublicUser; isNew: boolean } | { ok: false; field?: "email" | "password" | "name"; message: string };

export async function signUp(input: { name: string; email: string; password: string }): Promise<AuthResult> {
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  if (name.length < 2) return { ok: false, field: "name", message: "Enter your name." };
  if (!emailOk(email)) return { ok: false, field: "email", message: "Enter a valid email." };
  const pw = passwordProblem(input.password);
  if (pw) return { ok: false, field: "password", message: pw };
  const users = loadUsers();
  if (users.some((u) => u.email === email)) return { ok: false, field: "email", message: "An account with this email already exists. Log in instead." };
  const salt = randomHex(16);
  const now = Date.now();
  const user: User = {
    id: "u_" + randomHex(8),
    accountId: newAccountId(),
    name,
    email,
    salt,
    hash: await hashPassword(input.password, salt),
    createdAt: now,
    prefs: { defaultSymbol: "BTC", confirmOrders: true, notifyFills: true, notifyRisk: true },
    failCount: 0,
    lockUntil: 0,
    logins: [{ t: now, ok: true, detail: "Account created" }],
  };
  saveUsers([...users, user]);
  startSession(user);
  return { ok: true, user: toPublic(user), isNew: true };
}

export async function logIn(emailIn: string, password: string): Promise<AuthResult> {
  const email = emailIn.trim().toLowerCase();
  if (!emailOk(email)) return { ok: false, field: "email", message: "Enter a valid email." };
  if (!password) return { ok: false, field: "password", message: "Enter your password." };
  const users = loadUsers();
  const u = users.find((x) => x.email === email);
  const now = Date.now();
  if (u && u.lockUntil > now) return { ok: false, message: `Too many wrong passwords. Try again in ${Math.ceil((u.lockUntil - now) / 1000)} seconds.` };
  // Hash even for an unknown email, so both cases take the same time.
  const h = await hashPassword(password, u ? u.salt : "no-such-user");
  if (!u || !sameString(h, u.hash)) {
    if (u) {
      u.failCount += 1;
      const locked = u.failCount >= 5;
      if (locked) {
        u.lockUntil = now + 60_000;
        u.failCount = 0;
      }
      u.logins = [{ t: now, ok: false, detail: locked ? "Wrong password, locked for 60 s" : "Wrong password" }, ...u.logins].slice(0, 30);
      saveUsers(users);
    }
    return { ok: false, message: "Email or password is not right." };
  }
  u.failCount = 0;
  u.logins = [{ t: now, ok: true, detail: "Logged in on this browser" }, ...u.logins].slice(0, 30);
  saveUsers(users);
  startSession(u);
  return { ok: true, user: toPublic(u), isNew: false };
}

/** Makes the shared demo login if it is missing, then logs in with it. */
export async function logInDemo(): Promise<AuthResult> {
  if (!loadUsers().some((u) => u.email === DEMO_EMAIL)) {
    const r = await signUp({ name: "Demo Trader", email: DEMO_EMAIL, password: DEMO_PASSWORD });
    if (!r.ok) return r;
    return { ...r, isNew: true };
  }
  return logIn(DEMO_EMAIL, DEMO_PASSWORD);
}

export function updateProfile(id: string, patch: { name?: string; email?: string; prefs?: Partial<UserPrefs> }): AuthResult {
  const users = loadUsers();
  const u = users.find((x) => x.id === id);
  if (!u) return { ok: false, message: "Your session ended. Log in again." };
  if (patch.name !== undefined) {
    const n = patch.name.trim();
    if (n.length < 2) return { ok: false, field: "name", message: "Enter your name." };
    u.name = n;
  }
  if (patch.email !== undefined) {
    const e = patch.email.trim().toLowerCase();
    if (!emailOk(e)) return { ok: false, field: "email", message: "Enter a valid email." };
    if (users.some((x) => x.id !== id && x.email === e)) return { ok: false, field: "email", message: "Another account uses this email." };
    u.email = e;
  }
  if (patch.prefs) u.prefs = { ...u.prefs, ...patch.prefs };
  saveUsers(users);
  return { ok: true, user: toPublic(u), isNew: false };
}

export async function changePassword(id: string, current: string, next: string): Promise<AuthResult> {
  const users = loadUsers();
  const u = users.find((x) => x.id === id);
  if (!u) return { ok: false, message: "Your session ended. Log in again." };
  if (!sameString(await hashPassword(current, u.salt), u.hash)) return { ok: false, field: "password", message: "Current password is not right." };
  const pw = passwordProblem(next);
  if (pw) return { ok: false, message: pw };
  if (next === current) return { ok: false, message: "Pick a new password, not the same one." };
  u.salt = randomHex(16);
  u.hash = await hashPassword(next, u.salt);
  u.logins = [{ t: Date.now(), ok: true, detail: "Password changed" }, ...u.logins].slice(0, 30);
  saveUsers(users);
  startSession(u);
  return { ok: true, user: toPublic(u), isNew: false };
}

export function deleteUser(id: string) {
  saveUsers(loadUsers().filter((u) => u.id !== id));
  write("local", acctKey(id), null);
  logOut();
}

export function loadAccountData(id: string): AccountData | null {
  try {
    const raw = read("local", acctKey(id));
    return raw ? (JSON.parse(raw) as AccountData) : null;
  } catch {
    return null;
  }
}

export function saveAccountData(id: string, data: AccountData) {
  write("local", acctKey(id), JSON.stringify(data));
}
