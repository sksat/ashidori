// The admin API (server/src/admin.ts) as the admin page uses it. Requests are
// same-origin JSON; the sign-in (Cloudflare Access, or the dev token) rides
// on the browser's own cookies and headers.

export type UserStatus = "active" | "disabled";

export interface AdminUser {
  id: string;
  username: string | null;
  legacyName: string | null;
  email: string | null;
  status: UserStatus;
  createdAt: number;
  /** "self", "invite:<id>", or the e-mail address of the admin who created a legacy user. */
  createdBy: string;
  disabledAt: number | null;
  deviceCount: number;
  lastSeenAt: number | null;
  storageBytes: number;
  /** The user's own quota; null: the default (USER_QUOTA_BYTES). Missing from a server before migration 0010, which cannot set one. */
  quotaBytes?: number | null;
  batchCount: number;
  sharedCheckinCount: number;
}

export interface AdminDevice {
  id: string;
  name: string;
  createdAt: number;
  lastSeenAt: number | null;
  revoked: boolean;
  kind: "device" | "viewer";
  expiresAt: number | null;
  userId: string | null;
  username: string | null;
}

export type InviteStatus = "pending" | "used" | "expired" | "revoked";

export interface Invite {
  id: string;
  createdBy: string;
  createdAt: number;
  expiresAt: number;
  status: InviteStatus;
  usedAt: number | null;
  user: { id: string; username: string | null } | null;
  revokedAt: number | null;
}

export interface SharedCheckin {
  id: string;
  user: { id: string; username: string | null };
  t: number | null;
  venue: string | null;
  category: string | null;
  place: string | null;
  comment: string | null;
  updatedAt: number;
  userStatus: string;
}

export type LimitName = "USER_QUOTA_BYTES" | "USER_MAX_BATCHES" | "USER_MAX_DEVICES" | "USER_MAX_SHARED_CHECKINS" | "MAX_USERS" | "MAX_TOTAL_BYTES";

export interface Settings {
  admin: { email: string; via: "access" | "dev" };
  registration: { mode: "admin" | "open"; valid: boolean };
  limits: Array<{ name: LimitName; value: number | null; state: "default" | "set" | "invalid" }>;
  rateLimits: Array<{ name: string; bound: boolean }>;
  selfRegistrationReady: boolean;
  appLinks: { state: "unset" | "set" | "invalid"; count: number };
  access: { configured: boolean };
  devAdmin: boolean;
  usage: { userCount: number; totalBytes: number };
}

/** A code shown once: a pairing code, or an invite (with its id and link). */
export interface Issued {
  code: string;
  expiresAt: number;
}

export class AdminError extends Error {
  constructor(
    /** null: no response (network). */
    readonly status: number | null,
    readonly code: string,
  ) {
    super(code || `HTTP ${status}`);
  }

  /** The sign-in ended (Access redirects to its login, or the Worker says 401/403). */
  get signedOut(): boolean {
    return this.status === 401 || (this.status === 403 && this.code !== "forbidden");
  }
}

let onSignedOut: () => void = () => {};

/** Called whenever a request finds the sign-in gone. */
export function setSignedOutHandler(f: () => void): void {
  onSignedOut = f;
}

async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin", redirect: "manual", headers: { Accept: "application/json" } };
  if (body !== undefined) {
    init.headers = { Accept: "application/json", "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    throw new AdminError(null, "network");
  }
  // Access sends an expired session to its login page, on another origin.
  if (res.type === "opaqueredirect") {
    onSignedOut();
    throw new AdminError(401, "signed out");
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // Not JSON (a proxy's error page): the status says enough.
  }
  if (!res.ok) {
    const err = new AdminError(res.status, (json as { error?: unknown } | null)?.error?.toString() ?? "");
    if (err.signedOut) onSignedOut();
    throw err;
  }
  return json as T;
}

const id = encodeURIComponent;

export const api = {
  users: () => call<AdminUser[]>("/admin/users"),
  devices: () => call<AdminDevice[]>("/admin/devices"),
  invites: () => call<Invite[]>("/admin/invites"),
  checkins: () => call<SharedCheckin[]>("/admin/checkins"),
  settings: () => call<Settings>("/admin/settings"),
  createInvite: (ttlDays: number) => call<Issued & { id: string; link: string }>("/admin/invites", "POST", { ttlDays }),
  revokeInvite: (inviteId: string) => call<unknown>(`/admin/invites/${id(inviteId)}/revoke`, "POST"),
  setUsername: (userId: string, username: string) => call<AdminUser>(`/admin/users/${id(userId)}`, "PATCH", { username }),
  setQuota: (userId: string, quotaBytes: number | null) => call<unknown>(`/admin/users/${id(userId)}/quota`, "PUT", { quotaBytes }),
  pairingCode: (userId: string) => call<Issued>(`/admin/users/${id(userId)}/pairing`, "POST"),
  disable: (userId: string) => call<unknown>(`/admin/users/${id(userId)}/disable`, "POST"),
  enable: (userId: string) => call<unknown>(`/admin/users/${id(userId)}/enable`, "POST"),
  revokeDevice: (deviceId: string) => call<unknown>(`/admin/devices/${id(deviceId)}/revoke`, "POST"),
  deleteCheckin: (checkinId: string) => call<unknown>(`/admin/checkins/${id(checkinId)}/delete`, "POST"),
};
