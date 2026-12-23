// What the admin page derives from the API's lists, without the DOM:
// devices per user, what needs attention, and the formats of docs/web-ui.md
// (容量, 割合, 期限は残り時間, 1 時間単位に丸めた時刻).

import type { AdminDevice, AdminUser, Settings } from "./api";

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");

/** The username, or for a legacy user without one 「未設定」. */
export const nameOf = (u: Pick<AdminUser, "username">) => u.username ?? "未設定";

/** What identifies a legacy user without a username: their old name and e-mail address. */
export function legacyHint(u: Pick<AdminUser, "username" | "legacyName" | "email">): string | null {
  if (u.username) return null;
  const hint = [u.legacyName, u.email].filter((x) => x).join("、");
  return hint || null;
}

/** How the user was registered: 「招待」「招待なし」「管理者」 (a legacy user an admin created). */
export function howRegistered(createdBy: string): string {
  if (createdBy === "self") return "招待なし";
  if (createdBy.startsWith("invite:")) return "招待";
  return "管理者";
}

/** Binary units with one decimal (docs/web-ui.md 数値と単位). */
export function fmtBytes(n: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i === 0 ? String(v) : v.toFixed(1)} ${units[i]}`;
}

/** 3-digit grouping. */
export const fmtCount = (n: number) => n.toLocaleString("en-US");

/** Percent, rounded down; null without a limit. */
export const percent = (used: number, limit: number | null) => (limit && limit > 0 ? Math.floor((used / limit) * 100) : null);

export const WARN_PERCENT = 80;

/**
 * Time left until `t`: 「9:58」 under an hour (rounded up to the second),
 * 「5時間」 under a day, else 「6日」. Null once it has passed.
 */
export function remaining(t: number, now = Date.now()): string | null {
  const left = t - now;
  if (left <= 0) return null;
  if (left < HOUR) {
    const s = Math.ceil(left / 1000);
    return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  }
  if (left < DAY) return `${Math.floor(left / HOUR)}時間`;
  return `${Math.floor(left / DAY)}日`;
}

/** 「2026-10-14」 */
export function ymd(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 「2026-10-14 14:05」 */
export function ymdhm(t: number): string {
  const d = new Date(t);
  return `${ymd(t)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * A time the server rounds down to the hour (最終アクセス): 「1時間以内」,
 * 「3時間前」, 「2日前」, and from 7 days the date; the absolute form is
 * 「2026-10-14 13時台」 — never finer than the server keeps it.
 */
export function hourly(t: number, now = Date.now()): { rel: string; abs: string } {
  const d = new Date(t);
  const abs = `${ymd(t)} ${d.getHours()}時台`;
  const x = now - t;
  if (x < HOUR) return { rel: "1時間以内", abs };
  if (x < DAY) return { rel: `${Math.floor(x / HOUR)}時間前`, abs };
  if (x < 7 * DAY) return { rel: `${Math.floor(x / DAY)}日前`, abs };
  return { rel: ymd(t), abs };
}

/** 「15分前」 for exact times (creation, check-ins); from 7 days the date. */
export function ago(t: number, now = Date.now()): string {
  const x = now - t;
  if (x < MIN) return "1分以内";
  if (x < HOUR) return `${Math.floor(x / MIN)}分前`;
  if (x < DAY) return `${Math.floor(x / HOUR)}時間前`;
  if (x < 7 * DAY) return `${Math.floor(x / DAY)}日前`;
  return ymd(t);
}

/** The same rules as the server (follows.ts normalizeUsername): null if invalid. */
export function normalizeUsername(raw: string): string | null {
  const u = raw.trim().toLowerCase();
  return /^[a-z0-9_]{3,20}$/.test(u) ? u : null;
}

export type Inactive = AdminDevice & { why: "revoked" | "expired" };

export interface UserDevices {
  /** App devices that work. */
  apps: AdminDevice[];
  /** Browsers that work (not revoked, not expired), soonest expiry last. */
  browsers: AdminDevice[];
  /** Revoked app devices and revoked or expired browsers, newest first. */
  inactive: Inactive[];
}

/** A user's devices, as the user's detail shows them. */
export function devicesOf(all: AdminDevice[], userId: string, now = Date.now()): UserDevices {
  const out: UserDevices = { apps: [], browsers: [], inactive: [] };
  for (const d of all) {
    if (d.userId !== userId) continue;
    if (d.revoked) out.inactive.push({ ...d, why: "revoked" });
    else if (d.kind === "viewer" && (d.expiresAt === null || d.expiresAt <= now)) out.inactive.push({ ...d, why: "expired" });
    else if (d.kind === "viewer") out.browsers.push(d);
    else out.apps.push(d);
  }
  out.browsers.sort((a, b) => (b.expiresAt ?? 0) - (a.expiresAt ?? 0));
  out.inactive.sort((a, b) => b.createdAt - a.createdAt);
  return out;
}

/** Working browsers per user. */
export function activeBrowsers(all: AdminDevice[], now = Date.now()): Map<string, number> {
  const n = new Map<string, number>();
  for (const d of all)
    if (d.kind === "viewer" && d.userId && !d.revoked && d.expiresAt !== null && d.expiresAt > now) n.set(d.userId, (n.get(d.userId) ?? 0) + 1);
  return n;
}

export const LIMIT_LABELS: Record<Settings["limits"][number]["name"], string> = {
  USER_QUOTA_BYTES: "ユーザーごとの容量（既定）",
  USER_MAX_BATCHES: "ユーザーごとのファイル数",
  USER_MAX_DEVICES: "ユーザーごとの端末数",
  USER_MAX_SHARED_CHECKINS: "ユーザーごとの共有チェックイン数",
  MAX_USERS: "ユーザー数",
  MAX_TOTAL_BYTES: "サーバ全体の容量",
};

export const isBytes = (name: string) => name.endsWith("_BYTES");

export function limitOf(s: Settings, name: Settings["limits"][number]["name"]): number | null {
  return s.limits.find((l) => l.name === name)?.value ?? null;
}

/** The quota that applies to a user: their own, else the default; null if the default is invalid. */
export const quotaOf = (u: AdminUser, s: Settings): number | null => u.quotaBytes ?? limitOf(s, "USER_QUOTA_BYTES");

const GIB = 1024 ** 3;

/** The quota field's text (GiB, up to 3 decimals) in bytes; null if invalid. */
export function parseGib(raw: string): number | null {
  const t = raw.normalize("NFKC").trim();
  if (!/^\d{1,6}(\.\d{1,3})?$/.test(t)) return null;
  const n = Math.round(Number(t) * GIB);
  return n > 0 ? n : null;
}

/** Bytes as the quota field shows them. */
export const gibText = (bytes: number): string => String(Number((bytes / GIB).toFixed(3)));

/** Configuration problems that stop something, one sentence each (also the banner on every screen). */
export function configProblems(s: Settings): string[] {
  const out: string[] = [];
  const invalid = s.limits.filter((l) => l.state === "invalid").map((l) => l.name);
  if (invalid.length > 0) out.push(`設定の値が不正なため、ユーザー・端末・データの新規作成を停止しています（${invalid.join("、")}）。`);
  if (s.registration.mode === "open" && !s.selfRegistrationReady) out.push("回数制限の RL_ACCOUNT が未設定のため、招待なしでは登録できません。");
  return out;
}

export interface Attention {
  text: string;
  /** Where to act: a user's detail, or the settings. */
  to: { user: string } | "settings";
  level: "bad" | "warn";
}

/** What needs the admin's action, for the top of the users list (docs/web-ui.md 要対応). */
export function attention(users: AdminUser[], s: Settings): Attention[] {
  const out: Attention[] = configProblems(s).map((text) => ({ text, to: "settings" as const, level: "bad" as const }));
  const maxTotal = limitOf(s, "MAX_TOTAL_BYTES");
  const total = percent(s.usage.totalBytes, maxTotal);
  if (total !== null && total >= WARN_PERCENT)
    out.push({ text: `サーバ全体の保存量が上限の ${total}% です。`, to: "settings", level: total >= 100 ? "bad" : "warn" });
  const maxUsers = limitOf(s, "MAX_USERS");
  if (s.registration.mode === "open" && maxUsers !== null && s.usage.userCount >= maxUsers)
    out.push({ text: `ユーザー数が上限（${fmtCount(maxUsers)} 人）に達したため、招待なしでは登録できません。`, to: "settings", level: "warn" });
  for (const u of users) {
    const p = percent(u.storageBytes, quotaOf(u, s));
    if (u.status === "active" && p !== null && p >= WARN_PERCENT)
      out.push({ text: `${nameOf(u)} の使用量が上限の ${p}% です。`, to: { user: u.id }, level: p >= 100 ? "bad" : "warn" });
  }
  for (const u of users) {
    if (u.username) continue;
    const hint = legacyHint(u);
    out.push({ text: `ユーザー名が未設定のユーザーがいます${hint ? `（${hint}）` : ""}。`, to: { user: u.id }, level: "warn" });
  }
  return out;
}

export type UserSort = "created" | "name" | "lastSeen" | "usage";

export function sortUsers(users: AdminUser[], by: UserSort): AdminUser[] {
  const out = [...users];
  if (by === "name") out.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  else if (by === "lastSeen") out.sort((a, b) => (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0));
  else if (by === "usage") out.sort((a, b) => b.storageBytes - a.storageBytes);
  return out;
}

/** Search by username, legacy name or e-mail address, case-insensitively. */
export function matchUser(u: AdminUser, q: string): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  return [u.username, u.legacyName, u.email].some((x) => x?.toLowerCase().includes(s));
}

/**
 * Registration links as the server builds them (server/src/admin.ts,
 * pair.ts): the code in the fragment, which browsers never send.
 */
export const pairLink = (origin: string, code: string) => `${origin}/pair#c=${code}`;
export const inviteLink = (origin: string, code: string) => `${origin}/pair#i=${code}`;

/** 「ABCD-2345」, 「ABCD-2345-EFGH-6789」 */
export const displayCode = (code: string) => code.match(/.{1,4}/g)?.join("-") ?? code;
