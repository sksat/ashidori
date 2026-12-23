import { createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";
import app from "../src/index";
import { base64UrlEncode } from "../src/util";

export const ADMIN_DEV_TOKEN = "dev-admin-token-for-tests";
export const BASE = "https://ashidori.example";

/** A Rate Limiting binding stub; `allow` decides each call. */
export function fakeLimiter(allow: (key: string) => boolean = () => true): RateLimit & { keys: string[] } {
  const keys: string[] = [];
  return {
    keys,
    async limit({ key }: RateLimitOptions) {
      keys.push(key);
      return { success: allow(key) };
    },
  };
}

/**
 * The edge rate limiters never limit in tests unless a test overrides them:
 * their counters are not reset between tests.
 */
const NO_EDGE_LIMITS: Partial<Cloudflare.Env> = {
  RL_REGISTER: fakeLimiter(),
  RL_ACCOUNT: fakeLimiter(),
  RL_PAIRING: fakeLimiter(),
  RL_LOOKUP: fakeLimiter(),
};

export async function call(
  path: string,
  init: RequestInit = {},
  envOverrides: Partial<Cloudflare.Env> = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await app.fetch(new Request(BASE + path, init), { ...env, ...NO_EDGE_LIMITS, ...envOverrides }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

/** Stands in for the Static Assets binding: serves `files` (path → [type, body]), 404 otherwise. */
export function fakeAssets(files: Record<string, [string, string]>): Fetcher {
  return {
    async fetch(input: RequestInfo | URL) {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      const f = files[path];
      return f ? new Response(f[1], { headers: { "Content-Type": f[0] } }) : new Response("not found", { status: 404 });
    },
    connect() {
      throw new Error("not used");
    },
  } as unknown as Fetcher;
}

/** The built admin page as the fake binding serves it (web/dist/admin/). */
export const ADMIN_ASSETS: Partial<Cloudflare.Env> = {
  ASSETS: fakeAssets({
    "/admin/": ["text/html", '<!doctype html><script type="module" src="/admin/assets/index-abc.js"></script>'],
    "/admin/assets/index-abc.js": ["text/javascript", "export {}"],
  }),
} as Partial<Cloudflare.Env>;

export function adminCall(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${ADMIN_DEV_TOKEN}`);
  return call(path, { ...init, headers });
}

/** Sets a user's own quota as an admin (null: the default); returns the HTTP status. */
export async function setQuota(userId: string, quotaBytes: number | null): Promise<number> {
  const res = await adminCall(`/admin/users/${userId}/quota`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quotaBytes }),
  });
  return res.status;
}

/**
 * A user as an admin created it before invites (POST /admin/users, removed):
 * named `name`, with `handle` as its username if given (else a legacy user
 * without one). Inserted directly; it has no device yet.
 */
export async function createUser(name: string, email?: string, handle?: string): Promise<string> {
  const id = crypto.randomUUID();
  await env.DB.prepare(
    `INSERT INTO users (id, name, handle, email, status, created_at, created_by)
     VALUES (?1, ?2, ?3, ?4, 'active', ?5, 'dev-admin@localhost')`,
  )
    .bind(id, name, handle ?? null, email ?? null, Date.now())
    .run();
  return id;
}

/** An invite from the admin API: `{id, code, expiresAt, link}`. */
export async function createInvite(ttlDays?: number): Promise<{ id: string; code: string; expiresAt: number; link: string }> {
  const res = await adminCall("/admin/invites", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ttlDays === undefined ? {} : { ttlDays }),
  });
  if (res.status !== 201) throw new Error(`create invite failed: ${res.status}`);
  return (await res.json()) as { id: string; code: string; expiresAt: number; link: string };
}

let usernames = 0;
/** A username no other test user has. */
export function newUsername(): string {
  return `u${Date.now().toString(36)}_${(usernames++).toString(36)}`.slice(0, 20);
}

/** POST /v1/accounts with an invite (any REGISTRATION mode). */
export function acceptInvite(
  invite: string,
  username: string,
  token = newToken(),
  ip = "192.0.2.1",
  envOverrides: Partial<Cloudflare.Env> = {},
): Promise<Response> {
  return call(
    "/v1/accounts",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ token, username, invite, deviceName: "pixel" }),
    },
    envOverrides,
  );
}

/** The user that devices belong to unless a test says otherwise (created on demand). */
export async function defaultUserId(): Promise<string> {
  const row = await env.DB.prepare("SELECT id FROM users WHERE name = 'default'").first<{ id: string }>();
  return row?.id ?? (await createUser("default"));
}

/** A pairing code issued from the admin API for `userId` (default: the default user). */
export async function issueAdminCode(userId?: string): Promise<string> {
  const id = userId ?? (await defaultUserId());
  const res = await adminCall(`/admin/users/${id}/pairing`, { method: "POST" });
  if (res.status !== 201) throw new Error(`pairing failed: ${res.status}`);
  return ((await res.json()) as { code: string }).code;
}

/** A device token as the app generates it: 32 random bytes, base64url. */
export function newToken(): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
}

export function register(
  code: string,
  name = "pixel",
  ip = "192.0.2.1",
  token = newToken(),
  envOverrides: Partial<Cloudflare.Env> = {},
): Promise<Response> {
  return call(
    "/v1/devices/register",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify({ code, name, token }),
    },
    envOverrides,
  );
}

/** Env with open self-registration (REGISTRATION is "admin" in wrangler.jsonc). */
export const OPEN: Partial<Cloudflare.Env> = { REGISTRATION: "open" };

/**
 * POST /v1/accounts with `body` as JSON (a fresh token and a fresh username
 * are added unless `body` has them).
 */
export function selfRegister(
  body: Record<string, unknown> = { deviceName: "pixel" },
  ip = "192.0.2.1",
  envOverrides: Partial<Cloudflare.Env> = OPEN,
): Promise<Response> {
  const full = { ...body };
  if (!("token" in full)) full.token = newToken();
  if (!("username" in full)) full.username = newUsername();
  return call(
    "/v1/accounts",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify(full),
    },
    envOverrides,
  );
}

export async function newDevice(name = "pixel", userId?: string): Promise<{ deviceId: string; token: string }> {
  const token = newToken();
  const res = await register(await issueAdminCode(userId), name, "192.0.2.1", token);
  if (res.status !== 201) throw new Error(`register failed: ${res.status}`);
  return { ...((await res.json()) as { deviceId: string }), token };
}

export function authed(
  token: string,
  path: string,
  init: RequestInit = {},
  envOverrides: Partial<Cloudflare.Env> = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return call(path, { ...init, headers }, envOverrides);
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function putBatch(
  token: string,
  stream: string,
  seq: number | string,
  body: Uint8Array,
  hash?: string,
  envOverrides: Partial<Cloudflare.Env> = {},
): Promise<Response> {
  return authed(
    token,
    `/v1/batches/${stream}/${seq}`,
    {
      method: "PUT",
      headers: {
        "Content-Type": "application/octet-stream",
        "X-Content-SHA256": hash ?? (await sha256Hex(body)),
      },
      body,
    },
    envOverrides,
  );
}

/** A blob of at least MIN_BLOB_BYTES (32): the text, padded with spaces. */
export function blob(text: string): Uint8Array {
  return new TextEncoder().encode(text.padEnd(32, " "));
}

/** Inserts a device as it existed before accounts (user_id NULL). */
export async function legacyDevice(id: string): Promise<{ deviceId: string; token: string }> {
  const token = id.padEnd(43, "x");
  await env.DB.prepare("INSERT INTO devices (id, name, token_hash, created_at) VALUES (?1, ?1, ?2, ?3)")
    .bind(id, await sha256Hex(new TextEncoder().encode(token)), Date.now())
    .run();
  return { deviceId: id, token };
}

// ---- Shared check-ins and follows ----

export const CHECKIN = { rev: 1, t: 1_760_000_000_000, lat: 35.68, lon: 139.76, venue: "Cafe" };

export function putCheckin(token: string, localId: string, body: unknown): Promise<Response> {
  return authed(token, `/v1/checkins/shared/${localId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function unshare(token: string, localId: string, query = ""): Promise<Response> {
  return authed(token, `/v1/checkins/shared/${localId}${query}`, { method: "DELETE" });
}

export function postJson(token: string, path: string, body?: unknown): Promise<Response> {
  return authed(token, path, {
    method: "POST",
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

/** `follower` requests to follow `followee`'s user, and `followee` accepts. */
export async function follow(
  follower: { token: string; userId: string },
  followee: { token: string; userId: string },
): Promise<void> {
  const req = await postJson(follower.token, "/v1/follows", { userId: followee.userId });
  if (req.status !== 200) throw new Error(`follow request failed: ${req.status}`);
  const acc = await postJson(followee.token, `/v1/follow-requests/${follower.userId}/accept`);
  if (acc.status !== 200) throw new Error(`accept failed: ${acc.status}`);
}

/** A user with one device; its username is `handle`, else `name` if that is a valid username (else none, legacy). */
export async function newUser(name: string, handle?: string): Promise<{ userId: string; token: string; deviceId: string }> {
  const userId = await createUser(name, undefined, handle ?? (/^[a-z0-9_]{3,20}$/.test(name) ? name : undefined));
  return { userId, ...(await newDevice(name, userId)) };
}

export interface FeedItem {
  id: string;
  cursor: number;
  user: { id: string; username: string | null };
  t: number | null;
  lat: number | null;
  lon: number | null;
  venue: string | null;
  category: string | null;
  place: string | null;
  comment: string | null;
  updatedAt: number;
  deleted: boolean;
}

export interface Feed {
  items: FeedItem[];
  next: number | null;
  followsVersion: number;
}

export async function feed(token: string, query = ""): Promise<Feed> {
  const res = await authed(token, `/v1/checkins/feed${query}`);
  if (res.status !== 200) throw new Error(`feed failed: ${res.status}`);
  return (await res.json()) as Feed;
}

// ---- Cloudflare Access JWTs ----

export const ACCESS_TEAM = "ashidori-test.cloudflareaccess.com";
export const ACCESS_AUD = "test-aud";
export const ACCESS_KID = "test-kid";
export const ADMIN_EMAIL = "admin@example.com";
/** ADMIN_EMAILS used by accessCall unless overridden (mixed case and spaces on purpose). */
export const TEST_ADMIN_EMAILS = " Admin@Example.com , second-admin@example.com";

let accessKeys: Promise<{ keyPair: CryptoKeyPair; publicJwk: JsonWebKey }> | null = null;

export async function genRsaKey(): Promise<CryptoKeyPair> {
  return (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
}

function keys(): Promise<{ keyPair: CryptoKeyPair; publicJwk: JsonWebKey }> {
  accessKeys ??= (async () => {
    const keyPair = await genRsaKey();
    const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as JsonWebKey;
    return { keyPair, publicJwk };
  })();
  return accessKeys;
}

/** Serves the test signing key as the Access certs endpoint. Restore with vi.restoreAllMocks(). */
export async function mockAccessCerts(): Promise<ReturnType<typeof vi.fn>> {
  const { publicJwk } = await keys();
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === `https://${ACCESS_TEAM}/cdn-cgi/access/certs`) {
      return Response.json({ keys: [{ ...publicJwk, kid: ACCESS_KID, alg: "RS256", use: "sig" }] });
    }
    return new Response("unexpected fetch", { status: 500 });
  });
  return spy as unknown as ReturnType<typeof vi.fn>;
}

/**
 * An Access JWT. `email` defaults to ADMIN_EMAIL; pass `email: undefined` in
 * `claims` to omit it.
 */
export async function makeAccessJwt(
  claims: Record<string, unknown> = {},
  opts: { key?: CryptoKey; kid?: string; alg?: string } = {},
): Promise<string> {
  const enc = (o: unknown) => base64UrlEncode(new TextEncoder().encode(JSON.stringify(o)));
  const header = enc({ alg: opts.alg ?? "RS256", kid: opts.kid ?? ACCESS_KID, typ: "JWT" });
  const now = Math.floor(Date.now() / 1000);
  const payload = enc({
    aud: [ACCESS_AUD],
    iss: `https://${ACCESS_TEAM}`,
    exp: now + 600,
    iat: now,
    email: ADMIN_EMAIL,
    ...claims,
  });
  const sig = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    opts.key ?? (await keys()).keyPair.privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return `${header}.${payload}.${base64UrlEncode(new Uint8Array(sig))}`;
}

/** A request with an Access JWT and the dev token disabled, as in production. */
export function accessCall(
  jwt: string,
  path: string,
  init: RequestInit = {},
  envOverrides: Partial<Cloudflare.Env> = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Cf-Access-Jwt-Assertion", jwt);
  return call(path, { ...init, headers }, { ALLOW_DEV_ADMIN: "false", ADMIN_EMAILS: TEST_ADMIN_EMAILS, ...envOverrides });
}
