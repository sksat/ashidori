import { Hono } from "hono";
import { registrationMode, serverUsage } from "./accounts";
import { normalizeTeamDomain } from "./access";
import { adminAuth } from "./auth";
import { listRecentCheckins, removeCheckin } from "./checkins";
import { LIMIT_VARS, type LimitVar, parseCertFingerprints, parsePositiveInt } from "./config";
import { createPairingCode, listAllDevices, revokeDevice } from "./devices";
import type { AppEnv } from "./env";
import { createInvite, listInvites, parseInviteDays, revokeInvite } from "./invites";
import { clientKey, edgeAllowed, hitRateLimit, RULES, selfRegistrationEdgeReady } from "./ratelimit";
import { getUser, listUsers, parseQuota, parseUsernamePatch, setQuota, setUserStatus, setUsername, UsernameTaken } from "./users";
import { jsonError, readJson, TooLarge } from "./util";
import { type AssetsEnv, serve } from "./viewer";

// Operator API. Every route requires an admin (see adminAuth), which also
// rejects cross-origin requests. POST bodies, where present, must be JSON,
// which a cross-site form cannot send without a CORS preflight.
//
// Admins do not create users: they create invites (invites.ts), and the
// person creates their user on their first app device with a username of
// their choice. Admins set the username of legacy users that have none.
export const admin = new Hono<AppEnv>();

admin.use("*", adminAuth);

async function body(c: { req: { raw: Request } }): Promise<{ value: unknown } | { status: 400 | 413; error: string }> {
  try {
    return { value: await readJson(c.req.raw) };
  } catch (e) {
    if (e instanceof TooLarge) return { status: 413, error: "body too large" };
    return { status: 400, error: "invalid JSON body" };
  }
}

// ---- Invites ----

admin.get("/invites", async (c) => c.json(await listInvites(c.env.DB)));

// `{ttlDays?}` (1-30, default 7) → `{id, code, expiresAt, link}`. The code is
// returned only here; the server keeps its hash.
admin.post("/invites", async (c) => {
  const b = await body(c);
  if ("error" in b) return jsonError(c, b.status, b.error);
  const days = parseInviteDays(b.value);
  if (days === null) return jsonError(c, 400, "invalid ttlDays");
  const invite = await createInvite(c.env.DB, `admin:${c.get("adminEmail")}`, days);
  // The code goes in the fragment, which browsers never send to the server.
  const link = `${new URL(c.req.url).origin}/pair#i=${invite.code}`;
  return c.json({ ...invite, link }, 201);
});

admin.post("/invites/:id/revoke", async (c) => {
  const r = await revokeInvite(c.env.DB, c.req.param("id"));
  if (r === null) return jsonError(c, 404, "no such invite");
  if (r === "used") return jsonError(c, 409, "invite already used");
  return c.json({ revoked: true });
});

// ---- Users ----

admin.get("/users", async (c) => c.json(await listUsers(c.env.DB)));

// `{username}`: sets the username of a legacy user, or changes it.
admin.patch("/users/:id", async (c) => {
  const b = await body(c);
  if ("error" in b) return jsonError(c, b.status, b.error);
  const parsed = parseUsernamePatch(b.value);
  if (typeof parsed === "string") return jsonError(c, 400, parsed);
  try {
    const user = await setUsername(c.env.DB, c.req.param("id"), parsed.username);
    return user ? c.json(user) : jsonError(c, 404, "no such user");
  } catch (e) {
    if (e instanceof UsernameTaken) return jsonError(c, 409, "username taken");
    throw e;
  }
});

// `{quotaBytes}`: the user's own storage quota in bytes, or null for the
// default (USER_QUOTA_BYTES). The server's total (MAX_TOTAL_BYTES) still
// applies, so the quotas may add up to more than it.
admin.put("/users/:id/quota", async (c) => {
  const b = await body(c);
  if ("error" in b) return jsonError(c, b.status, b.error);
  const parsed = parseQuota(b.value);
  if (!parsed) return jsonError(c, 400, "invalid quotaBytes");
  const id = c.req.param("id");
  if (!(await setQuota(c.env.DB, id, parsed.quotaBytes))) return jsonError(c, 404, "no such user");
  return c.json({ id, quotaBytes: parsed.quotaBytes });
});

// A pairing code for a device of an existing user (for example a legacy
// user, or one who lost every device); the user enters it in the app.
admin.post("/users/:id/pairing", async (c) => {
  if (!(await edgeAllowed(c.env.RL_PAIRING, "RL_PAIRING", `pairing:admin:${c.get("adminEmail")}`))) {
    return jsonError(c, 429, "too many requests");
  }
  if (!(await hitRateLimit(c.env.DB, RULES.pairing, clientKey(c.req.raw)))) {
    return jsonError(c, 429, "too many requests");
  }
  const user = await getUser(c.env.DB, c.req.param("id"));
  if (!user) return jsonError(c, 404, "no such user");
  if (user.status !== "active") return jsonError(c, 409, "user is disabled");
  return c.json(await createPairingCode(c.env.DB, `admin:${c.get("adminEmail")}`, user.id, null), 201);
});

admin.post("/users/:id/disable", async (c) => {
  const user = await setUserStatus(c.env.DB, c.req.param("id"), "disabled");
  return user ? c.json(user) : jsonError(c, 404, "no such user");
});

admin.post("/users/:id/enable", async (c) => {
  const user = await setUserStatus(c.env.DB, c.req.param("id"), "active");
  return user ? c.json(user) : jsonError(c, 404, "no such user");
});

// ---- Devices (all users, including legacy devices without a user) ----

admin.get("/devices", async (c) => c.json(await listAllDevices(c.env.DB)));

admin.post("/devices/:id/revoke", async (c) => {
  if (!(await revokeDevice(c.env.DB, c.req.param("id"), "all"))) return jsonError(c, 404, "no such device");
  return c.json({ revoked: true });
});

// ---- Shared check-ins (moderation) ----
// Shared check-ins are plaintext by design (see checkins.ts); everything else
// users store is ciphertext the admin cannot read.

const ADMIN_CHECKINS_LIMIT = 200;

admin.get("/checkins", async (c) => c.json(await listRecentCheckins(c.env.DB, ADMIN_CHECKINS_LIMIT)));

admin.post("/checkins/:id/delete", async (c) => {
  if (!(await removeCheckin(c.env.DB, c.req.param("id")))) return jsonError(c, 404, "no such check-in");
  return c.json({ deleted: true });
});

// ---- Server settings (read-only) ----

const RATE_LIMIT_BINDINGS = ["RL_REGISTER", "RL_ACCOUNT", "RL_PAIRING", "RL_LOOKUP"] as const;

/**
 * What the admin page's サーバの設定 shows: the state of each variable, so
 * that a misconfiguration is visible, and who is signed in. Never a secret
 * (ADMIN_DEV_TOKEN) or the Access application's settings themselves.
 */
admin.get("/settings", async (c) => {
  const env = c.env;
  const reg = env.REGISTRATION ?? "";
  const limits = (Object.keys(LIMIT_VARS) as LimitVar[]).map((name) => {
    const n = parsePositiveInt(env[name]);
    return {
      name,
      value: n === null ? null : (n ?? LIMIT_VARS[name].default),
      state: n === null ? "invalid" : n === undefined ? "default" : "set",
    };
  });
  const fingerprints = parseCertFingerprints(env.ANDROID_CERT_SHA256);
  return c.json({
    admin: {
      email: c.get("adminEmail"),
      // adminAuth accepted a verified Access JWT, or else the dev token.
      via: c.req.header("Cf-Access-Jwt-Assertion") ? "access" : "dev",
    },
    registration: { mode: registrationMode(env), valid: reg === "" || reg === "admin" || reg === "open" },
    limits,
    rateLimits: RATE_LIMIT_BINDINGS.map((name) => ({ name, bound: env[name] !== undefined })),
    selfRegistrationReady: selfRegistrationEdgeReady(env),
    appLinks:
      fingerprints === null
        ? { state: "invalid", count: 0 }
        : { state: fingerprints.length > 0 ? "set" : "unset", count: fingerprints.length },
    access: { configured: normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN ?? "") !== "" && (env.CF_ACCESS_AUD ?? "") !== "" },
    devAdmin: env.ALLOW_DEV_ADMIN === "true",
    usage: await serverUsage(env.DB),
  });
});

// ---- The admin page ----
// Built with the viewer (web/admin/, `pnpm --dir web build`) into
// web/dist/admin/ and served only here, behind adminAuth. Its scripts are
// under /admin/assets/, which the viewer's CSP does not allow (viewer.ts), so
// the viewer page still runs only the viewer's own files.

/** The admin page's CSP: scripts only from /admin/assets/, requests only to this origin. */
export function adminCsp(origin: string): string {
  return [
    "default-src 'none'",
    `script-src ${origin}/admin/assets/`,
    "style-src 'self'",
    "connect-src 'self'",
    "img-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

admin.get("/", (c) => serve(c.req.raw, c.env as AssetsEnv, "/admin/", "no-cache", adminCsp(new URL(c.req.url).origin)));
// Hashed file names never change their content; private: only admins get them.
admin.get("/assets/:file{[A-Za-z0-9._-]+}", (c) =>
  serve(
    c.req.raw,
    c.env as AssetsEnv,
    `/admin/assets/${c.req.param("file")}`,
    "private, max-age=31536000, immutable",
    adminCsp(new URL(c.req.url).origin),
  ),
);
