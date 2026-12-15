// The browser's side of pairing v1 (docs/design/browser-pairing-v1.md):
// the browser shows a QR code (data/viewerqr.ts) that the app's 「ブラウザでも見る」
// scans, or its code, which the user types there instead; the QR code
// carries the commit c to the app without the server. Both show the same
// four words, the user approves in the app and presses
// 「一致する」 here, and the browser receives the batch key sealed to its
// temporary key. It receives nothing else: never K, the recovery code or
// the blob authentication key.
//
// Rules this module keeps (the design's "固定する時点" and "クライアントの状態"):
// - pkB and nB are sent only after nA arrived (the commit c binds them before).
// - id and code are pinned at the create response; nA, scope and ttl at their
//   first receipt; a later different value aborts the attempt.
// - The grant is opened only after the user pressed 「一致する」, and only if
//   every check passes; then the raw key is imported as a non-extractable
//   AES-GCM key and zeroed, and the temporary key pair is dropped.
// - Expiry: 10 minutes from the create response by a monotonic clock. Past
//   it nothing is sent; one more GET tells whether the attempt became active.
// - Results of an attempt that ended (or was replaced) are discarded.
// - Ending (abort, mismatch, expiry, failure) drops the keys, the grant and
//   the token here first and tells the UI; only then the abort (or the
//   revocation of a refused grant) is sent, in the background, with a
//   timeout, and its failure is ignored. Every request has the attempt's
//   abort signal and a timeout, so a server that does not answer never holds
//   anything back.
// - The viewer cap keeps the attempt: once the user confirmed and the app
//   approved, the page shows the slots the server reports and sends the
//   confirmation again by itself as soon as one is free (after 409 "too many
//   viewers" on confirm, or the app's approval refused after it). An
//   approval the app sends again after a slot was freed activates it as
//   well. It never presses 「一致する」 for the user.
// - The tab's slot secret R (data/slot.ts): the attempt names a new one, and
//   the previous registration's R if the tab has one, so that the activation
//   replaces that registration instead of taking another slot.
//
// The key, the grant and the token stay in memory: none of them goes to
// localStorage, sessionStorage or IndexedDB, so a reload or a closed tab
// starts over. Only R is kept for the tab (sessionStorage, data/slot.ts).

import { fromBase64UrlExact, hex, toBase64Url } from "./bytes";
import { importBatchKey } from "./crypto";
import { CODE_RE, GRANT_LEN, ID_LEN, KEY_LEN, SCOPE, TTLS, commitOf, newKeyPair, openGrant, sasWords, sha256, transcriptOf } from "./paircrypto";
import type { ViewerSession } from "./session";
import { noSlot, slotHashOf, type SlotKeeper } from "./slot";

export const POLL_MS = 2000;
export const ATTEMPT_MS = 10 * 60 * 1000;
/** Each request of an attempt, and the abort or revocation sent after it ended. */
export const REQUEST_TIMEOUT_MS = 15_000;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_RESPONSE = 16 * 1024;

export type EndReason =
  /** The user pressed 「一致しない」. */
  | "mismatch"
  /** The app (or the server) ended the attempt. */
  | "aborted"
  | "expired"
  /** A check failed, the server broke the protocol, or a value changed. */
  | "failed"
  /** Replaced or closed by this page. */
  | "cancelled";

/**
 * The user's viewer slots as the server reports them once an app claimed
 * the attempt: `active` of `max` count (the registration this attempt
 * replaces does not), `nextFreeAt` is the earliest expiry among them, and
 * `slots` (each expiry) once the app approved.
 */
export interface ViewerSlots {
  max: number;
  active: number;
  replaces: boolean;
  nextFreeAt: number | null;
  approved: boolean;
  slots: number[] | null;
}

/** The `viewers` field of a poll, or null if absent or malformed. */
export function parseViewerSlots(v: unknown): ViewerSlots | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const int = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  if (!int(o.max) || !int(o.active) || typeof o.replaces !== "boolean" || typeof o.approved !== "boolean") return null;
  if (o.nextFreeAt !== null && !int(o.nextFreeAt)) return null;
  let slots: number[] | null = null;
  if (o.slots !== undefined) {
    if (!Array.isArray(o.slots) || o.slots.length > 64 || !o.slots.every(int)) return null;
    slots = o.slots as number[];
  }
  return { max: o.max, active: o.active, replaces: o.replaces, nextFreeAt: o.nextFreeAt as number | null, approved: o.approved, slots };
}

/** Whether the slots leave no room for this registration. */
export const atCap = (v: ViewerSlots | null): boolean => !!v && v.active >= v.max;

export type PairingEvent =
  /** The attempt was created: its code, and its id and commit c for the QR code. */
  | { kind: "code"; code: string; id: string; commit: Uint8Array }
  /** The app entered the code; the words follow once it sent its nonce. */
  | { kind: "claimed" }
  | { kind: "words"; words: string[]; scope: string; ttl: number }
  /** The user confirmed; waiting for the app's approval. */
  | { kind: "waiting" }
  /**
   * The user's browsers are at the cap (5): the attempt stays open. Another
   * browser ended, `retry()` confirms again; the app's approval sent again
   * also activates it.
   */
  | { kind: "limit" }
  /** The user's viewer slots, each time they change. */
  | { kind: "viewers"; viewers: ViewerSlots }
  /** `slot`: the R that the next pairing in this tab names to replace this registration, if the server bound it. */
  | { kind: "done"; session: ViewerSession; slot: Uint8Array | null }
  | { kind: "ended"; reason: EndReason };

export interface PairingDeps {
  fetch: typeof fetch;
  /** Origin of the API; "" = same origin. */
  base: string;
  /** Monotonic milliseconds (performance.now). */
  now(): number;
  /** Wall-clock milliseconds, for the registration time shown. */
  wall(): number;
  sleep(ms: number): Promise<void>;
  random(n: number): Uint8Array;
  keyPair(): Promise<{ keys: CryptoKeyPair; pkB: Uint8Array }>;
  importKey(raw: Uint8Array): Promise<CryptoKey>;
  /** Timeout of each request (default REQUEST_TIMEOUT_MS). */
  timeoutMs?: number;
  /** The tab's slot secret (default: none, every pairing takes a slot of its own). */
  slot?: SlotKeeper;
}

/**
 * A signal that aborts when `parent` does or after `ms`; `done()` releases
 * the timer and the listener.
 */
export function timeoutSignal(parent: AbortSignal | null, ms: number): { signal: AbortSignal; done(): void } {
  const c = new AbortController();
  const onAbort = () => c.abort();
  if (parent?.aborted) c.abort();
  else parent?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => c.abort(), ms);
  return {
    signal: c.signal,
    done() {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
  };
}

/**
 * A POST that nothing waits for: sent after the local state was dropped,
 * with a timeout, its failure ignored. Resolves when it is over (for tests).
 */
export function postInBackground(f: typeof fetch, url: string, token: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<void> {
  const t = timeoutSignal(null, timeoutMs);
  return f(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    credentials: "omit",
    cache: "no-store",
    referrerPolicy: "no-referrer",
    signal: t.signal,
  })
    .then(
      () => {},
      () => {},
    )
    .finally(() => t.done());
}

export function browserDeps(): PairingDeps {
  return {
    fetch: fetch.bind(globalThis),
    base: "",
    now: () => performance.now(),
    wall: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    keyPair: newKeyPair,
    importKey: importBatchKey,
  };
}

/** Ends the run with a reason. */
class End extends Error {
  constructor(readonly reason: EndReason) {
    super(reason);
  }
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
}

interface Pinned {
  nA: Uint8Array;
  scope: string;
  ttl: number;
}

export class PairingAttempt {
  private keys: CryptoKeyPair | null = null;
  private pkB: Uint8Array = new Uint8Array(0);
  private nB: Uint8Array = new Uint8Array(0);
  private c: Uint8Array = new Uint8Array(0);
  private token = "";
  private id = "";
  private idBytes: Uint8Array = new Uint8Array(0);
  private code = "";
  private deadline = Infinity;
  private pinned: Pinned | null = null;
  private th: Uint8Array | null = null;
  private grant: { bytes: Uint8Array; deviceId: string; expiresAt: number | null; slotBound: boolean } | null = null;
  /** This attempt's slot secret R, unless the server took the create without it. */
  private slot: Uint8Array | null = null;
  /** The slots of the last poll that reported them. */
  private viewers: ViewerSlots | null = null;
  private viewersKey = "";
  /** The state of the last poll. */
  private polled = "";
  private confirmed = false;
  private confirmSent = false;
  /** The confirmation met the viewer cap; set again by retry(). */
  private limited = false;
  private claimedSeen = false;
  private closed = false;
  private wake: (() => void) | null = null;
  /** Aborts every request of the attempt once it ended. */
  private readonly requests = new AbortController();
  /** A viewer whose grant was refused: revoked once the attempt ended. */
  private revokeAfter: string | null = null;

  constructor(
    private readonly deps: PairingDeps,
    private readonly onEvent: (e: PairingEvent) => void,
  ) {}

  /** Milliseconds left of the attempt (10 minutes from the create response). */
  remainingMs(): number {
    return Math.max(0, this.deadline - this.deps.now());
  }

  get ended(): boolean {
    return this.closed;
  }

  /** Runs the attempt to its end; every outcome is reported as an event. */
  async run(): Promise<void> {
    try {
      await this.create();
      await this.waitForNonce();
      await this.reveal();
      await this.showAndReceive();
    } catch (e) {
      const reason = e instanceof End ? e.reason : "failed";
      const tellServer = !this.closed && reason !== "cancelled" && reason !== "expired";
      const [id, token] = [this.id, this.token];
      // Locally first: the keys, the grant and the token go, and the UI is told.
      this.finish(reason);
      const revoke = this.revokeAfter;
      this.revokeAfter = null;
      if (revoke) this.revokeInBackground(revoke, token);
      else if (tellServer) this.abortInBackground(id, token);
    }
  }

  /** 「一致する」: allows the grant to be opened. */
  confirm(): void {
    if (this.closed || !this.th || this.confirmed) return;
    this.confirmed = true;
    this.emit({ kind: "waiting" });
    this.wake?.();
  }

  /** After the viewer cap: confirms again (the user ended another browser). */
  retry(): void {
    if (this.closed || !this.limited) return;
    this.limited = false;
    this.confirmSent = false;
    this.emit({ kind: "waiting" });
    this.wake?.();
  }

  /** 「一致しない」: drops the keys, then aborts the attempt on the server in the background. */
  async mismatch(): Promise<void> {
    if (this.closed) return;
    const [id, token] = [this.id, this.token];
    this.closed = true;
    this.wake?.();
    this.finish("mismatch", true);
    this.abortInBackground(id, token);
  }

  /** Closes the attempt without an event (the page replaced it); the abort follows in the background. */
  async cancel(): Promise<void> {
    if (this.closed) return;
    const [id, token] = [this.id, this.token];
    this.closed = true;
    this.wake?.();
    this.finish("cancelled");
    this.abortInBackground(id, token);
  }

  // ---- steps ----

  private async create(): Promise<void> {
    const { keys, pkB } = await this.deps.keyPair();
    if (pkB.byteLength !== KEY_LEN) throw new End("failed");
    this.keys = keys;
    this.pkB = pkB;
    this.nB = this.deps.random(KEY_LEN);
    this.c = await commitOf(this.pkB, this.nB);
    // The tab's slot: a new R, and the previous registration's to replace.
    const prev = await (this.deps.slot ?? noSlot).previous();
    this.check();
    let slot: Record<string, string> | null = null;
    if (this.deps.slot) {
      this.slot = this.deps.random(32);
      slot = { slotHash: await slotHashOf(this.slot) };
      if (prev) slot.replaces = toBase64Url(prev);
    }
    // A token already in use (409) is replaced once by a new one. A server
    // without the slot fields (a Worker rolled back before migration 0009's
    // code) refuses them once; the attempt then goes on without them.
    let tokenTries = 0;
    for (;;) {
      this.token = toBase64Url(this.deps.random(32));
      const tokenHash = hex(await sha256(new TextEncoder().encode(this.token)));
      const r = await this.send("POST", "/v1/viewer-pairings", { commit: toBase64Url(this.c), tokenHash, ...slot }, false);
      this.check();
      if (r.status === 409 && r.body.error === "token already in use" && tokenTries++ === 0) continue;
      if (r.status === 400 && r.body.error === "unexpected fields" && slot) {
        slot = null;
        this.slot = null;
        continue;
      }
      if (r.status !== 201) throw new End("failed");
      const idBytes = fromBase64UrlExact(r.body.id, ID_LEN);
      const code = r.body.code;
      if (!idBytes || typeof code !== "string" || !CODE_RE.test(code)) throw new End("failed");
      this.id = r.body.id as string;
      this.idBytes = idBytes;
      this.code = code;
      this.deadline = this.deps.now() + ATTEMPT_MS;
      this.emit({ kind: "code", code, id: this.id, commit: this.c.slice() });
      return;
    }
  }

  /** Polls until nA arrives; pins nA, scope and ttl. pkB and nB are not sent before. */
  private async waitForNonce(): Promise<void> {
    for (;;) {
      const s = await this.poll();
      if (s && this.pinned) return;
      await this.pause();
    }
  }

  private async reveal(): Promise<void> {
    for (;;) {
      this.ensureTime();
      const r = await this.send("POST", `/v1/viewer-pairings/${this.id}/reveal`, { pkB: toBase64Url(this.pkB), nB: toBase64Url(this.nB) }, true);
      this.check();
      if (r.status === 200) break;
      if (r.status !== 0) this.refused(r);
      await this.pause();
    }
    const p = this.pinned!;
    this.th = await transcriptOf({ id: this.idBytes, code: this.code, c: this.c, nA: p.nA, scope: p.scope, ttl: p.ttl, pkB: this.pkB, nB: this.nB });
    const words = await sasWords(this.th);
    this.check();
    this.emit({ kind: "words", words, scope: p.scope, ttl: p.ttl });
  }

  /** Waits for the user's decision and the app's approval, then opens the grant. */
  private async showAndReceive(): Promise<void> {
    for (;;) {
      if (this.confirmed && !this.confirmSent && !this.limited && this.deps.now() < this.deadline) {
        const r = await this.send("POST", `/v1/viewer-pairings/${this.id}/confirm`, undefined, true);
        this.check();
        if (r.status === 200) this.confirmSent = true;
        else if (r.status === 409 && r.body.error === "too many viewers") {
          // The attempt stays revealed: keep polling (the app may approve
          // again once a slot is free) and let the user retry.
          this.limited = true;
          this.emit({ kind: "limit" });
        } else if (r.status !== 0) this.refused(r);
      }
      await this.poll();
      if (this.confirmed && this.grant) return this.receive();
      this.watchCap();
      await this.pause();
    }
  }

  /**
   * After the user confirmed and the app approved, while not active: the cap
   * as the polls report it. At the cap, the page shows it (also when the
   * app's approval was the one refused); once a slot is free, it sends the
   * confirmation again, which activates (both sides have acted).
   */
  private watchCap(): void {
    if (!this.confirmed || this.polled !== "revealed" || !this.viewers?.approved) return;
    if (atCap(this.viewers)) {
      if (this.confirmSent && !this.limited) {
        this.limited = true;
        this.emit({ kind: "limit" });
      }
    } else if (this.limited || this.confirmSent) {
      this.limited = false;
      this.confirmSent = false;
      this.emit({ kind: "waiting" });
    }
  }

  private async receive(): Promise<void> {
    const g = this.grant!;
    let raw: Uint8Array | null = null;
    try {
      raw = await openGrant(this.keys!, this.th!, this.pinned!.nA, g.bytes);
      const batchKey = await this.deps.importKey(raw);
      this.check();
      const session: ViewerSession = {
        token: this.token,
        batchKey,
        deviceId: g.deviceId,
        name: "このブラウザ",
        registeredAt: this.deps.wall(),
        expiresAt: g.expiresAt,
        storage: "tab",
        source: "pairing",
      };
      this.closed = true;
      this.drop();
      this.emit({ kind: "done", session, slot: g.slotBound ? this.slot : null }, true);
    } catch (e) {
      if (e instanceof End) throw e;
      // The key is not used: this browser's registration is ended, once the
      // attempt dropped everything (run()).
      this.revokeAfter = g.deviceId;
      throw new End("failed");
    } finally {
      raw?.fill(0);
    }
  }

  // ---- polling ----

  /**
   * One GET of the attempt. Checks the pinned values and keeps the first
   * grant. Returns null on a network error. Past the deadline, this is the
   * one last GET: it ends the attempt unless the grant can be opened.
   */
  private async poll(): Promise<Reply | null> {
    const late = this.deps.now() >= this.deadline;
    const r = await this.send("GET", `/v1/viewer-pairings/${this.id}`, undefined, true);
    this.check();
    if (r.status === 0) {
      if (late) throw new End("expired");
      return null;
    }
    if (r.status !== 200) this.refused(r);
    const b = r.body;
    const state = b.state;
    if (state === "aborted") throw new End("aborted");
    if (typeof state !== "string" || !["open", "claimed", "nonce", "revealed", "active"].includes(state)) throw new End("failed");
    this.polled = state;
    const v = parseViewerSlots(b.viewers);
    if (v) {
      const key = JSON.stringify(v);
      if (key !== this.viewersKey) {
        this.viewersKey = key;
        this.viewers = v;
        this.emit({ kind: "viewers", viewers: v });
      }
    }
    if (state !== "open" && !this.claimedSeen) {
      this.claimedSeen = true;
      if (!this.pinned) this.emit({ kind: "claimed" });
    }
    if (b.nA !== undefined || b.scope !== undefined || b.ttl !== undefined) this.pin(b);
    else if (state === "nonce" || state === "revealed" || state === "active") throw new End("failed");
    if (state === "active") {
      // Only after our own reveal can the attempt be active.
      if (!this.th) throw new End("failed");
      const bytes = fromBase64UrlExact(b.grant, GRANT_LEN);
      const deviceId = b.deviceId;
      const exp = b.viewerExpiresAt;
      if (typeof b.grant === "string" && !bytes) {
        // A grant of the wrong length is refused like any failed check.
        if (typeof deviceId === "string" && DEVICE_ID_RE.test(deviceId)) this.revokeAfter = deviceId;
        throw new End("failed");
      }
      if (bytes && typeof deviceId === "string" && DEVICE_ID_RE.test(deviceId)) {
        const expiresAt = typeof exp === "number" && Number.isFinite(exp) ? exp : null;
        if (!this.grant) this.grant = { bytes, deviceId, expiresAt, slotBound: b.slotBound === true };
        else if (this.grant.deviceId !== deviceId || hex(this.grant.bytes) !== hex(bytes)) throw new End("failed");
      }
    }
    if (late && !(this.confirmed && this.grant)) throw new End("expired");
    return r;
  }

  /** Pins nA, scope and ttl at their first receipt; any later difference aborts. */
  private pin(b: Record<string, unknown>): void {
    const nA = fromBase64UrlExact(b.nA, KEY_LEN);
    const scope = b.scope;
    const ttl = b.ttl;
    if (!nA || scope !== SCOPE || typeof ttl !== "number" || !(TTLS as readonly number[]).includes(ttl)) throw new End("failed");
    if (!this.pinned) {
      this.pinned = { nA, scope, ttl };
      return;
    }
    if (hex(this.pinned.nA) !== hex(nA) || this.pinned.scope !== scope || this.pinned.ttl !== ttl) throw new End("failed");
  }

  /** An error answer: the attempt is over, whatever it was. */
  private refused(r: Reply): never {
    if (r.status === 410) throw new End("expired");
    if (r.body.state === "aborted") throw new End("aborted");
    throw new End("failed");
  }

  // ---- plumbing ----

  /** Before a POST: nothing is sent after the deadline. */
  private ensureTime(): void {
    if (this.deps.now() >= this.deadline) throw new End("expired");
  }

  private check(): void {
    if (this.closed) throw new End("cancelled");
  }

  /** Waits for the next poll, or less when the user acted. */
  private async pause(): Promise<void> {
    this.check();
    await Promise.race([this.deps.sleep(POLL_MS), new Promise<void>((r) => (this.wake = r))]);
    this.wake = null;
    this.check();
  }

  /**
   * A request, with the attempt's token if `auth`. A network error, a
   * timeout or the attempt's end gives status 0. Every request of the
   * attempt is idempotent on the server, so the callers send it again after
   * one.
   */
  private async send(method: string, path: string, body: unknown, auth: boolean): Promise<Reply> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (auth) headers.Authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const t = timeoutSignal(this.requests.signal, this.deps.timeoutMs ?? REQUEST_TIMEOUT_MS);
    try {
      let res: Response;
      try {
        res = await this.deps.fetch(this.deps.base + path, {
          method,
          headers,
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          signal: t.signal,
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch {
        return { status: 0, body: {} };
      }
      let parsed: Record<string, unknown> = {};
      try {
        const text = await res.text();
        if (text.length > MAX_RESPONSE) return { status: res.status >= 400 ? res.status : 502, body: {} };
        const j = JSON.parse(text) as unknown;
        if (j && typeof j === "object" && !Array.isArray(j)) parsed = j as Record<string, unknown>;
      } catch {
        // Not JSON (or cut off): the status decides, unless the request was aborted.
        if (t.signal.aborted) return { status: 0, body: {} };
      }
      return { status: res.status, body: parsed };
    } finally {
      t.done();
    }
  }

  /** The abort of an ended attempt; the attempt expires anyway if it is lost. */
  private abortInBackground(id: string, token: string): void {
    if (!id || !token) return;
    void postInBackground(this.deps.fetch, `${this.deps.base}/v1/viewer-pairings/${id}/abort`, token, this.deps.timeoutMs);
  }

  /** The revocation of a viewer whose grant was refused; it expires anyway, and the app can end it. */
  private revokeInBackground(deviceId: string, token: string): void {
    if (!token) return;
    void postInBackground(this.deps.fetch, `${this.deps.base}/v1/devices/${encodeURIComponent(deviceId)}/revoke`, token, this.deps.timeoutMs);
  }

  /** Drops the temporary key pair and the values that only this attempt used. */
  private drop(): void {
    this.keys = null;
    this.nB.fill(0);
    this.grant = null;
  }

  private finish(reason: EndReason, force = false): void {
    const wasClosed = this.closed;
    this.closed = true;
    this.requests.abort();
    this.drop();
    this.token = "";
    if (reason === "cancelled" && wasClosed && !force) return;
    this.emit({ kind: "ended", reason }, true);
  }

  private emit(e: PairingEvent, final = false): void {
    if (this.closed && !final) return;
    this.onEvent(e);
  }
}
