// The browser's side of pairing v1 against a fake server that also plays
// the app (claim, nonce, approve with an HPKE-sealed grant).

import { describe, expect, it } from "vitest";
import { buf, concat, fromBase64UrlExact, hex, toBase64Url } from "../src/data/bytes";
import { importBatchKey } from "../src/data/crypto";
import { ATTEMPT_MS, atCap, PairingAttempt, parseViewerSlots, type EndReason, type PairingDeps, type PairingEvent } from "../src/data/pairing";
import { slotHashOf, type SlotKeeper } from "../src/data/slot";
import { appNonceOf, commitOf, grantInfo, newKeyPair, sasWords, sha256, suite, transcriptOf } from "../src/data/paircrypto";

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));

interface Req {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
  auth: string | null;
  at: number;
}

type Plain = (sA: Uint8Array, batchKey: Uint8Array) => Uint8Array;

/** The server, with the app's steps as methods the tests call from hooks. */
class Fake {
  clock = 0;
  reqs: Req[] = [];
  state = "open";
  idBytes = rand(16);
  id = toBase64Url(this.idBytes);
  code = "ABCD2345";
  tokenHash = "";
  commit: Uint8Array = new Uint8Array(0);
  nA: Uint8Array | null = null;
  sA = rand(32);
  scope = "batch-v1";
  ttl = 3600;
  pkB: Uint8Array | null = null;
  nB: Uint8Array | null = null;
  confirmed = false;
  grant: Uint8Array | null = null;
  deviceId = "viewer-1";
  batchKey = rand(32);
  /** Called before each GET is answered (the app acts between polls). */
  onGet: (f: Fake, n: number) => void | Promise<void> = () => {};
  /** Overrides the next create answers. */
  createAnswers: number[] = [];
  /** Returns active with the grant as soon as one exists, without the browser's confirm. */
  activeBeforeConfirm = false;
  gets = 0;
  /** Requests whose path this matches never get an answer (only their signal ends them). */
  hang: (method: string, path: string) => boolean = () => false;
  /** Signals of the hanging requests, and whether each was aborted. */
  hung: { path: string; signal: AbortSignal | null }[] = [];
  /** Active viewers of the user (the cap is 5). */
  viewers = 0;
  activateOnGet = true;
  /** Report the user's viewer slots in the polls, as the server of migration 0009 does. */
  reportViewers = false;
  /** Whether the viewer carries the attempt's slot hash (slotBound). */
  slotBound = true;
  /** A server before migration 0009's code: refuses the slot fields. */
  noSlotFields = false;

  deps(extra: Partial<PairingDeps> = {}): PairingDeps {
    return {
      fetch: this.fetch,
      base: "",
      now: () => this.clock,
      wall: () => 1_760_000_000_000 + this.clock,
      sleep: (ms) => {
        this.clock += ms;
        return new Promise((r) => setTimeout(r, 0));
      },
      random: rand,
      keyPair: newKeyPair,
      importKey: importBatchKey,
      ...extra,
    };
  }

  // ---- the app ----

  claim() {
    if (this.state === "open") this.state = "claimed";
  }
  async nonce() {
    this.nA = await appNonceOf(this.sA);
    this.state = "nonce";
  }
  async th(): Promise<Uint8Array> {
    return transcriptOf({ id: this.idBytes, code: this.code, c: this.commit, nA: this.nA!, scope: this.scope, ttl: this.ttl, pkB: this.pkB!, nB: this.nB! });
  }
  async approve(plain: Plain = (sA, k) => concat([Uint8Array.of(1), sA, k])) {
    const s = suite();
    const pk = await s.kem.importKey("raw", buf(this.pkB!).buffer, true);
    const ctx = await s.createSenderContext({ recipientPublicKey: pk, info: buf(grantInfo(await this.th())).buffer });
    const ct = new Uint8Array(await ctx.seal(buf(plain(this.sA, this.batchKey)).buffer, new ArrayBuffer(0)));
    this.grant = concat([new Uint8Array(ctx.enc), ct]);
    this.activate();
  }
  activate() {
    if (this.state === "revealed" && this.grant && (this.confirmed || this.activeBeforeConfirm) && this.viewers < 5) {
      this.state = "active";
      this.viewers++;
    }
  }

  // ---- HTTP ----

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const path = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const auth = headers.get("Authorization")?.replace(/^Bearer /, "") ?? null;
    this.reqs.push({ method, path, body, auth, at: this.clock });
    if (this.hang(method, path)) {
      const signal = init?.signal ?? null;
      this.hung.push({ path, signal });
      return new Promise<Response>((_, reject) => signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    }
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    if (path === "/v1/viewer-pairings" && method === "POST") {
      if (this.noSlotFields && ("slotHash" in body! || "replaces" in body!)) return json(400, { error: "unexpected fields" });
      const status = this.createAnswers.shift() ?? 201;
      if (status === 409) return json(409, { error: "token already in use" });
      this.tokenHash = String(body!.tokenHash);
      this.commit = fromBase64UrlExact(body!.commit, 32)!;
      return json(201, { id: this.id, code: this.code, expiresAt: 1_760_000_600_000 });
    }
    if (path.startsWith("/v1/devices/") && path.endsWith("/revoke")) return json(200, { revoked: true });
    if (!auth || hex(await sha256(new TextEncoder().encode(auth))) !== this.tokenHash) return json(401, { error: "unauthorized" });
    const base = `/v1/viewer-pairings/${this.id}`;
    if (path === base && method === "GET") {
      await this.onGet(this, ++this.gets);
      // Stands for the app's approval (sent again after the cap) between polls.
      if (this.activateOnGet) this.activate();
      const out: Record<string, unknown> = { state: this.state, expiresAt: 1_760_000_600_000 };
      if (this.nA && this.state !== "aborted") Object.assign(out, { nA: toBase64Url(this.nA), scope: this.scope, ttl: this.ttl });
      if (this.state === "active") Object.assign(out, { grant: toBase64Url(this.grant!), deviceId: this.deviceId, viewerExpiresAt: 1_760_003_600_000, slotBound: this.slotBound });
      if (this.reportViewers && ["claimed", "nonce", "revealed"].includes(this.state)) {
        const slots = Array.from({ length: this.viewers }, (_, i) => 1_760_001_000_000 + i);
        out.viewers = { max: 5, active: this.viewers, replaces: false, nextFreeAt: slots[0] ?? null, approved: !!this.grant, ...(this.grant ? { slots } : {}) };
      }
      return json(200, out);
    }
    if (path === `${base}/reveal`) {
      if (this.state !== "nonce") return json(409, { error: "invalid state", state: this.state });
      this.pkB = fromBase64UrlExact(body!.pkB, 32);
      this.nB = fromBase64UrlExact(body!.nB, 32);
      expect(hex(await commitOf(this.pkB!, this.nB!))).toBe(hex(this.commit));
      this.state = "revealed";
      return json(200, { state: this.state });
    }
    if (path === `${base}/confirm`) {
      if (this.state !== "revealed" && this.state !== "active") return json(409, { error: "invalid state", state: this.state });
      this.confirmed = true;
      this.activate();
      if (this.state === "revealed" && this.grant) return json(409, { error: "too many viewers" });
      return json(200, { state: this.state });
    }
    if (path === `${base}/abort`) {
      if (this.state !== "active") this.state = "aborted";
      return json(200, { state: this.state });
    }
    return json(404, { error: "not found" });
  };
}

/** The honest app: claims on the 1st poll, sends its nonce on the 2nd, approves once revealed. */
const honestApp = async (f: Fake, n: number) => {
  if (n === 1) f.claim();
  if (n === 2) await f.nonce();
  if (f.state === "revealed" && !f.grant) await f.approve();
};

async function runAttempt(f: Fake, react: (e: PairingEvent, a: PairingAttempt) => void, extra: Partial<PairingDeps> = {}) {
  const events: PairingEvent[] = [];
  let a: PairingAttempt | null = null;
  a = new PairingAttempt(f.deps(extra), (e) => {
    events.push(e);
    react(e, a!);
  });
  await a.run();
  return { events, attempt: a };
}

const confirmOnWords = (e: PairingEvent, a: PairingAttempt) => {
  if (e.kind === "words") a.confirm();
};
const endOf = (events: PairingEvent[]): EndReason | "done" | null => {
  const last = events[events.length - 1];
  return last?.kind === "done" ? "done" : last?.kind === "ended" ? last.reason : null;
};

describe("pairing v1, browser side", () => {
  it("pairs with an honest app: same words, a non-extractable batch key, memory-only session", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    const { events } = await runAttempt(f, confirmOnWords);
    expect(events.map((e) => e.kind)).toEqual(["code", "claimed", "words", "waiting", "done"]);
    // The QR code's fields: the attempt's id and the commit the server received.
    const code = events[0] as Extract<PairingEvent, { kind: "code" }>;
    expect(code).toMatchObject({ code: "ABCD2345", id: f.id });
    expect(hex(code.commit)).toBe(hex(f.commit));
    const words = events.find((e) => e.kind === "words") as Extract<PairingEvent, { kind: "words" }>;
    expect(words.words).toEqual(await sasWords(await f.th()));
    expect(words).toMatchObject({ scope: "batch-v1", ttl: 3600 });
    const done = events.at(-1) as Extract<PairingEvent, { kind: "done" }>;
    const s = done.session;
    expect(s).toMatchObject({ deviceId: "viewer-1", storage: "tab", source: "pairing", expiresAt: 1_760_003_600_000 });
    expect(s.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hex(await sha256(new TextEncoder().encode(s.token)))).toBe(f.tokenHash);
    expect(s.batchKey.extractable).toBe(false);
    expect(s.batchKey.algorithm.name).toBe("AES-GCM");
    // The key is the app's batch key: it opens what that key sealed.
    const raw = await crypto.subtle.importKey("raw", buf(f.batchKey), "AES-GCM", false, ["encrypt"]);
    const iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, raw, buf(new TextEncoder().encode("ok")));
    expect(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(iv) }, s.batchKey, ct))).toBe("ok");
    // pkB and nB only after nA; nothing but GETs carries no token.
    const reveal = f.reqs.findIndex((r) => r.path.endsWith("/reveal"));
    const firstNonce = f.gets >= 2 ? 2 : Infinity;
    expect(f.reqs.filter((r, i) => i < reveal && r.method === "GET").length).toBeGreaterThanOrEqual(firstNonce);
    expect(f.reqs.slice(1).every((r) => r.auth === s.token)).toBe(true);
    expect(f.reqs[0]!.body).toEqual({ commit: toBase64Url(f.commit), tokenHash: f.tokenHash });
  });

  it("does not reveal pkB and nB before nA arrives", async () => {
    const f = new Fake();
    f.onGet = async (x, n) => {
      if (n === 1) x.claim();
      if (n === 6) await x.nonce();
      if (x.state === "revealed" && !x.grant) await x.approve();
    };
    const { events } = await runAttempt(f, confirmOnWords);
    expect(endOf(events)).toBe("done");
    const reveal = f.reqs.findIndex((r) => r.path.endsWith("/reveal"));
    expect(f.reqs.slice(0, reveal).filter((r) => r.method === "GET")).toHaveLength(6);
  });

  it("aborts when nA, scope or ttl changes after it was pinned", async () => {
    for (const change of [
      (x: Fake) => (x.nA = rand(32)),
      (x: Fake) => (x.ttl = 86400),
      (x: Fake) => (x.scope = "batch-v2"),
    ]) {
      const f = new Fake();
      f.onGet = async (x, n) => {
        if (n === 1) x.claim();
        if (n === 2) await x.nonce();
        if (n === 4) change(x);
      };
      const { events } = await runAttempt(f, () => {});
      expect(endOf(events)).toBe("failed");
      expect(f.reqs.at(-1)!.path).toMatch(/\/abort$/);
      expect(events.some((e) => e.kind === "done")).toBe(false);
    }
  });

  it("refuses a scope or ttl other than v1's", async () => {
    for (const [scope, ttl] of [
      ["batch-v2", 3600],
      ["batch-v1", 7200],
    ] as const) {
      const f = new Fake();
      f.scope = scope;
      f.ttl = ttl;
      f.onGet = honestApp;
      const { events } = await runAttempt(f, confirmOnWords);
      expect(endOf(events)).toBe("failed");
      expect(f.reqs.some((r) => r.path.endsWith("/reveal"))).toBe(false);
    }
  });

  it("never opens a grant before 「一致する」", async () => {
    const f = new Fake();
    f.activeBeforeConfirm = true;
    let imported = 0;
    let confirmAt = -1;
    f.onGet = async (x, n) => {
      await honestApp(x, n);
      if (n === 10) confirmAt = n;
    };
    let attempt: PairingAttempt | null = null;
    const { events } = await runAttempt(
      f,
      (e, a) => {
        attempt = a;
        void e;
      },
      {
        importKey: async (raw) => {
          imported++;
          expect(confirmAt).toBeGreaterThan(0);
          return importBatchKey(raw);
        },
        sleep: (ms) => {
          f.clock += ms;
          // The user presses 「一致する」 only after several polls saw the grant.
          if (f.gets === 10) attempt?.confirm();
          return new Promise((r) => setTimeout(r, 0));
        },
      },
    );
    expect(endOf(events)).toBe("done");
    expect(imported).toBe(1);
  });

  it("refuses a grant whose sA does not match nA, and ends the browser's registration", async () => {
    const f = new Fake();
    f.onGet = async (x, n) => {
      if (n === 1) x.claim();
      if (n === 2) await x.nonce();
      if (x.state === "revealed" && !x.grant) await x.approve((_sA, k) => concat([Uint8Array.of(1), rand(32), k]));
    };
    let imported = 0;
    const { events } = await runAttempt(f, confirmOnWords, { importKey: async (r) => (imported++, importBatchKey(r)) });
    expect(endOf(events)).toBe("failed");
    expect(imported).toBe(0);
    expect(f.reqs.some((r) => r.path === "/v1/devices/viewer-1/revoke" && r.method === "POST")).toBe(true);
  });

  it("refuses a plaintext of another length or version", async () => {
    for (const plain of [
      (sA: Uint8Array, k: Uint8Array) => concat([Uint8Array.of(2), sA, k]),
      (sA: Uint8Array, k: Uint8Array) => concat([Uint8Array.of(1), sA, k, Uint8Array.of(0)]),
      (sA: Uint8Array, k: Uint8Array) => concat([Uint8Array.of(1), sA, k.subarray(1)]),
    ]) {
      const f = new Fake();
      f.onGet = async (x, n) => {
        if (n === 1) x.claim();
        if (n === 2) await x.nonce();
        if (x.state === "revealed" && !x.grant) await x.approve(plain);
      };
      const { events } = await runAttempt(f, confirmOnWords);
      expect(endOf(events)).toBe("failed");
    }
  });

  it("「一致しない」 aborts on the server and drops the attempt", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    const { events } = await runAttempt(f, (e, a) => {
      if (e.kind === "words") void a.mismatch();
    });
    expect(endOf(events)).toBe("mismatch");
    // The abort is sent in the background, after the keys were dropped.
    await new Promise((r) => setTimeout(r, 10));
    expect(f.state).toBe("aborted");
    expect(f.reqs.some((r) => r.path.endsWith("/confirm"))).toBe(false);
    expect(events.filter((e) => e.kind === "ended")).toHaveLength(1);
  });

  it("an attempt the app aborted ends as aborted", async () => {
    const f = new Fake();
    f.onGet = async (x, n) => {
      await honestApp(x, n);
      if (n === 3) x.state = "aborted";
    };
    const { events } = await runAttempt(f, () => {});
    expect(endOf(events)).toBe("aborted");
  });

  it("expires 10 minutes after the create response: no request is sent after it but one GET", async () => {
    const f = new Fake();
    f.onGet = (x, n) => {
      if (n === 1) x.claim();
    };
    const { events } = await runAttempt(f, () => {});
    expect(endOf(events)).toBe("expired");
    const late = f.reqs.filter((r) => r.at >= ATTEMPT_MS);
    expect(late).toHaveLength(1);
    expect(late[0]!.method).toBe("GET");
  });

  it("past the deadline, one GET still finds an attempt that became active", async () => {
    const f = new Fake();
    // The app approves only after the browser's deadline; the server activated it just before.
    f.onGet = async (x, n) => {
      if (n === 1) x.claim();
      if (n === 2) await x.nonce();
      if (x.state === "revealed" && x.clock >= ATTEMPT_MS && !x.grant) await x.approve();
    };
    const { events } = await runAttempt(f, confirmOnWords);
    expect(endOf(events)).toBe("done");
    expect(f.reqs.filter((r) => r.at >= ATTEMPT_MS)).toHaveLength(1);
  });

  it("retries the create with a new token after 409 token already in use", async () => {
    const f = new Fake();
    f.createAnswers = [409];
    f.onGet = honestApp;
    const { events } = await runAttempt(f, confirmOnWords);
    expect(endOf(events)).toBe("done");
    const creates = f.reqs.filter((r) => r.path === "/v1/viewer-pairings");
    expect(creates).toHaveLength(2);
    expect(creates[0]!.body!.tokenHash).not.toBe(creates[1]!.body!.tokenHash);
    expect(creates[0]!.body!.commit).toBe(creates[1]!.body!.commit);
  });

  it("gives up after a second 409", async () => {
    const f = new Fake();
    f.createAnswers = [409, 409];
    const { events } = await runAttempt(f, () => {});
    expect(endOf(events)).toBe("failed");
  });

  it("discards results of an attempt the page left", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    const events: PairingEvent[] = [];
    let a: PairingAttempt | null = null;
    a = new PairingAttempt(f.deps(), (e) => {
      events.push(e);
      if (e.kind === "claimed") void a!.cancel();
    });
    await a.run();
    await new Promise((r) => setTimeout(r, 10));
    expect(events.map((e) => e.kind)).toEqual(["code", "claimed"]);
    expect(f.reqs.filter((r) => r.path.endsWith("/abort"))).toHaveLength(1);
    expect(f.state).toBe("aborted");
    // Nothing was sent after the abort.
    expect(f.reqs.at(-1)!.path).toMatch(/\/abort$/);
    expect(a.ended).toBe(true);
  });

  it("refuses a malformed create answer", async () => {
    const f = new Fake();
    f.id = "short";
    const { events } = await runAttempt(f, () => {});
    expect(endOf(events)).toBe("failed");
  });
});

type Inside = { keys: unknown; token: string; grant: unknown };
const inside = (a: PairingAttempt) => {
  const x = a as unknown as Inside;
  return { keys: x.keys, token: x.token, grant: x.grant };
};
const DROPPED = { keys: null, token: "", grant: null };
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("pairing v1: the keys go first, the server is told in the background", () => {
  it("「一致しない」 with a server that never answers the abort: dropped at once, the abort times out", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    f.hang = (_m, p) => p.endsWith("/abort");
    let atEnd: ReturnType<typeof inside> | null = null;
    let mismatched = false;
    const { events, attempt } = await runAttempt(
      f,
      (e, a) => {
        if (e.kind === "words") void a.mismatch().then(() => (mismatched = true));
        if (e.kind === "ended") atEnd = inside(a);
      },
      { timeoutMs: 30 },
    );
    expect(endOf(events)).toBe("mismatch");
    expect(atEnd).toEqual(DROPPED);
    expect(inside(attempt)).toEqual(DROPPED);
    await tick(0);
    expect(mismatched).toBe(true);
    // The abort was sent after that, and is still unanswered; its timeout ends it.
    expect(f.hung.map((x) => x.path)).toEqual([`/v1/viewer-pairings/${f.id}/abort`]);
    expect(f.hung[0]!.signal!.aborted).toBe(false);
    await tick(60);
    expect(f.hung[0]!.signal!.aborted).toBe(true);
  });

  it("a refused grant: the keys go and the UI is told before the revocation, which a hanging server cannot hold", async () => {
    const f = new Fake();
    f.onGet = async (x, n) => {
      if (n === 1) x.claim();
      if (n === 2) await x.nonce();
      if (x.state === "revealed" && !x.grant) await x.approve((_sA, k) => concat([Uint8Array.of(1), rand(32), k]));
    };
    f.hang = (_m, p) => p.endsWith("/revoke");
    let atEnd: ReturnType<typeof inside> | null = null;
    const { events } = await runAttempt(
      f,
      (e, a) => {
        if (e.kind === "words") a.confirm();
        if (e.kind === "ended") {
          atEnd = inside(a);
          // Not sent yet when the page learns of the end.
          expect(f.hung).toHaveLength(0);
        }
      },
      { timeoutMs: 30 },
    );
    expect(endOf(events)).toBe("failed");
    expect(atEnd).toEqual(DROPPED);
    expect(f.hung.map((x) => x.path)).toEqual(["/v1/devices/viewer-1/revoke"]);
    await tick(60);
    expect(f.hung[0]!.signal!.aborted).toBe(true);
  });

  it("every request has a timeout, and ending the attempt aborts the one in flight", async () => {
    // A GET that never answers times out and is sent again.
    const f = new Fake();
    f.onGet = honestApp;
    let n = 0;
    f.hang = (m) => m === "GET" && ++n === 1;
    const { events } = await runAttempt(f, confirmOnWords, { timeoutMs: 20 });
    expect(endOf(events)).toBe("done");
    expect(f.hung[0]!.signal!.aborted).toBe(true);

    // 「中止する」 while a GET hangs (with a long timeout): over at once, the GET aborted.
    const g = new Fake();
    g.onGet = honestApp;
    g.hang = (m) => m === "GET" && g.state === "revealed";
    const started = Date.now();
    const r = await runAttempt(
      g,
      (e, a) => {
        if (e.kind === "words") setTimeout(() => void a.mismatch(), 20);
      },
      { timeoutMs: 60_000 },
    );
    expect(endOf(r.events)).toBe("mismatch");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(g.hung.every((x) => x.path.endsWith("/abort") || x.signal!.aborted)).toBe(true);
  });
});

describe("pairing v1: at the viewer cap", () => {
  /** The app approves first; the user presses 「一致する」 on the poll after the approval. */
  function approveFirst(f: Fake, more: (x: Fake, n: number) => void = () => {}) {
    let attempt: PairingAttempt | null = null;
    f.onGet = async (x, n) => {
      const approved = !!x.grant;
      await honestApp(x, n);
      if (approved && !x.confirmed) attempt?.confirm();
      more(x, n);
    };
    return (a: PairingAttempt) => (attempt = a);
  }

  it("approve → confirm: the browser keeps the attempt and its 「再試行」 activates once a slot is free", async () => {
    const f = new Fake();
    f.viewers = 5;
    // Only the browser's retry activates here.
    f.activateOnGet = false;
    const bind = approveFirst(f);
    const { events } = await runAttempt(f, (e, a) => {
      bind(a);
      if (e.kind === "limit") {
        // The user ends another browser, then retries.
        f.viewers = 4;
        setTimeout(() => a.retry(), 0);
      }
    });
    expect(events.map((e) => e.kind)).toEqual(["code", "claimed", "words", "waiting", "limit", "waiting", "done"]);
    expect(f.reqs.filter((r) => r.path.endsWith("/confirm"))).toHaveLength(2);
    expect(f.reqs.some((r) => r.path.endsWith("/abort"))).toBe(false);
  });

  it("approve → confirm: the app's approval sent again after a slot was freed activates without a retry here", async () => {
    const f = new Fake();
    f.viewers = 5;
    let limitAt = -1;
    // A few polls after the cap, a slot is freed and the app approves again (the server activates).
    const bind = approveFirst(f, (x, n) => {
      if (limitAt > 0 && n === limitAt + 3) x.viewers = 4;
    });
    const { events } = await runAttempt(f, (e, a) => {
      bind(a);
      if (e.kind === "limit") limitAt = f.gets;
    });
    expect(endOf(events)).toBe("done");
    expect(events.some((e) => e.kind === "limit")).toBe(true);
    expect(f.reqs.filter((r) => r.path.endsWith("/confirm"))).toHaveLength(1);
  });

  it("confirm → approve at the cap: the browser keeps waiting, and the activation still arrives", async () => {
    const f = new Fake();
    f.viewers = 5;
    f.onGet = async (x, n) => {
      if (n === 1) x.claim();
      if (n === 2) await x.nonce();
      // The app approves only after the browser confirmed, and is refused at first (409 on its side).
      if (x.state === "revealed" && x.confirmed && !x.grant) await x.approve();
      if (x.grant && n === 12) x.viewers = 4;
    };
    const { events } = await runAttempt(f, confirmOnWords);
    expect(endOf(events)).toBe("done");
    expect(events.some((e) => e.kind === "limit")).toBe(false);
  });
});

describe("pairing v1: the viewer slots and the tab's slot secret", () => {
  /** A keeper with a fixed previous R; records what the page saves. */
  function keeper(prev: Uint8Array | null): SlotKeeper {
    return { previous: async () => prev, save() {}, clear() {}, hold() {} };
  }

  it("names a new slot and the previous one, and hands the new R over once the server bound it", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    const prev = rand(32);
    const { events } = await runAttempt(f, confirmOnWords, { slot: keeper(prev) });
    const body = f.reqs[0]!.body!;
    expect(Object.keys(body).sort()).toEqual(["commit", "replaces", "slotHash", "tokenHash"]);
    expect(body.replaces).toBe(toBase64Url(prev));
    const done = events.at(-1) as Extract<PairingEvent, { kind: "done" }>;
    expect(done.slot).not.toBeNull();
    expect(body.slotHash).toBe(await slotHashOf(done.slot!));
    expect(hex(done.slot!)).not.toBe(hex(prev));
  });

  it("without a previous registration, names only the new slot; an unbound viewer hands no R over", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    f.slotBound = false;
    const { events } = await runAttempt(f, confirmOnWords, { slot: keeper(null) });
    expect(Object.keys(f.reqs[0]!.body!).sort()).toEqual(["commit", "slotHash", "tokenHash"]);
    expect(events.at(-1)).toMatchObject({ kind: "done", slot: null });
  });

  it("a server that refuses the slot fields gets the create again without them", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    f.noSlotFields = true;
    const { events } = await runAttempt(f, confirmOnWords, { slot: keeper(rand(32)) });
    expect(f.reqs.filter((r) => r.path === "/v1/viewer-pairings")).toHaveLength(2);
    expect(f.reqs[1]!.body).toEqual({ commit: toBase64Url(f.commit), tokenHash: f.tokenHash });
    expect(events.at(-1)).toMatchObject({ kind: "done", slot: null });
  });

  it("reports the slots once claimed, before the words", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    f.reportViewers = true;
    f.viewers = 2;
    const { events } = await runAttempt(f, confirmOnWords);
    const first = events.findIndex((e) => e.kind === "viewers");
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(events.findIndex((e) => e.kind === "words"));
    expect(events[first]).toMatchObject({ viewers: { max: 5, active: 2, approved: false, slots: null } });
    expect(endOf(events)).toBe("done");
  });

  it("confirm → approve at the cap: shows the cap, and confirms again by itself once a slot is free", async () => {
    const f = new Fake();
    f.viewers = 5;
    f.reportViewers = true;
    // Only the browser's confirmation activates here (the app's approval was refused).
    f.activateOnGet = false;
    let freeAt = -1;
    f.onGet = async (x, n) => {
      if (n === 1) x.claim();
      if (n === 2) await x.nonce();
      if (x.state === "revealed" && x.confirmed && !x.grant) {
        await x.approve();
        freeAt = n + 3;
      }
      if (n === freeAt) x.viewers = 4;
    };
    const { events } = await runAttempt(f, confirmOnWords);
    expect(endOf(events)).toBe("done");
    const kinds = events.map((e) => e.kind);
    expect(kinds.indexOf("limit")).toBeGreaterThan(kinds.indexOf("waiting"));
    const capped = events.find((e) => e.kind === "viewers" && e.viewers.approved) as Extract<PairingEvent, { kind: "viewers" }>;
    expect(capped.viewers.slots).toHaveLength(5);
    expect(f.reqs.filter((r) => r.path.endsWith("/confirm"))).toHaveLength(2);
  });

  it("never confirms for the user: a free slot before 「一致する」 sends nothing", async () => {
    const f = new Fake();
    f.onGet = honestApp;
    f.reportViewers = true;
    const { events } = await runAttempt(f, (e, a) => {
      if (e.kind === "words") setTimeout(() => void a.mismatch(), 0);
    });
    expect(endOf(events)).toBe("mismatch");
    expect(f.reqs.some((r) => r.path.endsWith("/confirm"))).toBe(false);
  });

  it("parses the slots strictly", () => {
    expect(parseViewerSlots({ max: 5, active: 5, replaces: false, nextFreeAt: 1, approved: true, slots: [1, 2] })).toMatchObject({ slots: [1, 2] });
    expect(parseViewerSlots({ max: 5, active: 1, replaces: true, nextFreeAt: null, approved: false })).toMatchObject({ slots: null });
    expect(parseViewerSlots({ max: 5, active: -1, replaces: false, nextFreeAt: null, approved: false })).toBeNull();
    expect(parseViewerSlots({ max: 5, active: 1, replaces: "no", nextFreeAt: null, approved: false })).toBeNull();
    expect(parseViewerSlots({ max: 5, active: 1, replaces: false, nextFreeAt: null, approved: true, slots: ["x"] })).toBeNull();
    expect(parseViewerSlots([1])).toBeNull();
    expect(atCap(parseViewerSlots({ max: 5, active: 5, replaces: false, nextFreeAt: 1, approved: false }))).toBe(true);
  });
});
