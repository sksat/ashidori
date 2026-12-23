// Replays the action sequences of formal/quint/ViewerSlots.qnt against the
// real handlers and D1, and after every step compares the state of the
// database with the state of the model. The sequences are generated from the
// model on every run (scripts/quint-traces.ts): if the model or the code
// changes alone, this test fails.
//
// The model's action    here
// activate, refuse      POST /v1/viewer-pairings/:id/confirm of an approved attempt
// abort                 POST /v1/viewer-pairings/:id/abort
// end                   the viewer revokes itself, or (odd viewers) its expiry passes
// revokeApprover        POST /v1/devices/:id/revoke of the approving devices
//
// `revokedBy` is the model's own history; the database does not record it.

import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Step, Trace } from "../scripts/quint-traces";
import { base64UrlEncode as b64 } from "../src/util";
import { call, newDevice, newToken, newUser, sha256Hex } from "./helpers";

const enc = new TextEncoder();
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
const concat = (...parts: Uint8Array[]) => new Uint8Array(parts.flatMap((p) => [...p]));
const slotHash = (r: Uint8Array) => sha256Hex(concat(enc.encode("ashidori viewer slot v1"), r));

let ip = 0;
async function post(token: string | null, path: string, body?: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const headers: Record<string, string> = { "CF-Connecting-IP": `198.51.100.${(ip++ % 250) + 1}` };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await call(path, { method: "POST", headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

interface Attempt {
  id: string;
  token: string;
}

/** An attempt that the app approved: only the browser's confirmation is missing. */
async function approved(app: string, slot: Uint8Array | null, replaces: Uint8Array | null): Promise<Attempt> {
  const token = newToken();
  const [pkB, nB] = [rand(32), rand(32)];
  const digest = await crypto.subtle.digest("SHA-256", concat(enc.encode("ashidori pair commit v1"), pkB, nB));
  const created = await post(null, "/v1/viewer-pairings", {
    commit: b64(new Uint8Array(digest)),
    tokenHash: await sha256Hex(enc.encode(token)),
    ...(slot ? { slotHash: await slotHash(slot) } : {}),
    ...(replaces ? { replaces: b64(replaces) } : {}),
  });
  expect(created.status).toBe(201);
  const id = created.body.id as string;
  const at = `/v1/viewer-pairings/${id}`;
  expect((await post(app, "/v1/viewer-pairings/claim", { code: created.body.code })).status).toBe(200);
  expect((await post(app, `${at}/nonce`, { nA: b64(rand(32)), scope: "batch-v1", ttl: 3600 })).status).toBe(200);
  expect((await post(token, `${at}/reveal`, { pkB: b64(pkB), nB: b64(nB) })).status).toBe(200);
  expect((await post(app, `${at}/approve`, { grant: b64(rand(113)) })).status).toBe(200);
  return { id, token };
}

const ATT: Record<string, string> = { revealed: "Pending", active: "Active", aborted: "Aborted" };

async function replay(trace: Trace): Promise<void> {
  const init = trace[0]!.state;
  const old = (init.live as [number, boolean][]).filter(([, live]) => live).map(([v]) => v);
  const slots = new Map<number, Uint8Array>();
  const slotOf = (n: number) => (n === 0 ? null : (slots.get(n) ?? slots.set(n, rand(32)).get(n)!));

  // Users 1 and 2. The attempts are approved by devices of their own, which
  // revokeApprover revokes; the viewers that exist at the start by another.
  const users = [await newUser("one"), await newUser("two")];
  const approvers = [await newDevice("approver", users[0]!.userId), await newDevice("approver", users[1]!.userId)];
  const viewers = new Map<number, { deviceId: string; token: string }>();
  const deviceOf = async (a: Attempt) =>
    (await env.DB.prepare("SELECT device_id AS d FROM viewer_pairings WHERE id = ?1").bind(a.id).first<{ d: string | null }>())!.d;
  const initialSlots = new Map(init.vslot as [number, number][]);
  for (const v of old) {
    const a = await approved(users[0]!.token, slotOf(initialSlots.get(v)!), null);
    expect((await post(a.token, `/v1/viewer-pairings/${a.id}/confirm`)).body).toEqual({ state: "active" });
    viewers.set(v, { deviceId: (await deviceOf(a))!, token: a.token });
  }
  // aUser, aSlot and aReplaces of the model.
  const attempts = new Map<number, Attempt>();
  for (const [a] of init.att as [number, string][]) {
    attempts.set(a, await approved(approvers[a === 3 ? 1 : 0]!.token, slotOf(10 + a), slotOf(a <= 3 ? 1 : 0)));
  }

  const act = async ({ action, picks }: Step): Promise<void> => {
    const a = picks.a as number;
    const at = `/v1/viewer-pairings/${attempts.get(a)?.id}`;
    switch (action) {
      case "activate":
        expect(await post(attempts.get(a)!.token, `${at}/confirm`)).toEqual({ status: 200, body: { state: "active" } });
        viewers.set(100 + a, { deviceId: (await deviceOf(attempts.get(a)!))!, token: attempts.get(a)!.token });
        return;
      case "refuse":
        expect(await post(attempts.get(a)!.token, `${at}/confirm`)).toEqual({ status: 409, body: { error: "too many viewers" } });
        return;
      case "abort":
        expect((await post(attempts.get(a)!.token, `${at}/abort`)).status).toBe(200);
        return;
      case "end": {
        const v = picks.v as number;
        const { deviceId, token } = viewers.get(v)!;
        if (v % 2 === 1) await env.DB.prepare("UPDATE devices SET expires_at = 1 WHERE id = ?1").bind(deviceId).run();
        else expect((await post(token, `/v1/devices/${deviceId}/revoke`)).status).toBe(200);
        return;
      }
      case "revokeApprover":
        for (const d of approvers) expect((await post(d.token, `/v1/devices/${d.deviceId}/revoke`)).status).toBe(200);
        return;
      default:
        throw new Error(`the model has an action that this replay does not know: ${action}`);
    }
  };

  const check = async ({ state }: Step, at: string): Promise<void> => {
    const rows = (await env.DB.prepare("SELECT id, user_id, slot_hash, revoked_at IS NULL AND expires_at > ?1 AS live FROM devices WHERE kind = 'viewer'")
      .bind(Date.now())
      .all<{ id: string; user_id: string; slot_hash: string | null; live: number }>()).results;
    const row = (v: number) => rows.find((r) => r.id === viewers.get(v)?.deviceId);
    const pairs = <T>(name: string) => state[name] as [number, T][];
    const got = {
      viewers: rows.length,
      vuser: pairs("vuser").map(([v]) => [v, users.findIndex((u) => u.userId === row(v)?.user_id) + 1]),
      vslot: await Promise.all(
        pairs<number>("vslot").map(async ([v, n]) => {
          const h = row(v)?.slot_hash ?? null;
          const want = slotOf(n);
          return [v, h === null ? 0 : want && h === (await slotHash(want)) ? n : -1];
        }),
      ),
      live: pairs("live").map(([v]) => [v, row(v)?.live === 1]),
      att: await Promise.all(
        [...attempts].map(async ([a, t]) => {
          const r = await env.DB.prepare("SELECT state FROM viewer_pairings WHERE id = ?1").bind(t.id).first<{ state: string }>();
          return [a, ATT[r!.state] ?? r!.state];
        }),
      ),
    };
    expect(got, at).toEqual({
      viewers: pairs<number>("vuser").filter(([, u]) => u !== 0).length,
      vuser: state.vuser,
      vslot: state.vslot,
      live: state.live,
      att: state.att,
    });
  };

  await check(trace[0]!, "init");
  for (const [i, step] of trace.entries()) {
    if (i === 0) continue;
    await act(step);
    await check(step, `step ${i}: ${step.action} ${JSON.stringify(step.picks)}`);
  }
}

describe("ViewerSlots (formal/quint/ViewerSlots.qnt)", () => {
  const traces = env.QUINT_VIEWER_SLOTS;

  it("the sequences reach every action of the model", () => {
    const actions = new Set(traces.flat().map((s) => s.action));
    expect([...actions].sort()).toEqual(["abort", "activate", "end", "init", "refuse", "revokeApprover"]);
  });

  it.each(traces.map((t, i) => [i, t] as const))("sequence %i", async (_, trace) => {
    await replay(trace);
  });
});
