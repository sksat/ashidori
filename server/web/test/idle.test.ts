// The viewing session's limits: 15 minutes without interaction, 12 hours in
// total, the server's expiry; on two clocks.

import { describe, expect, it } from "vitest";
import { CHECK_MS, IDLE_MS, IdleLock, SESSION_MS, elapsed, lockReason, type IdleDeps, type LockReason } from "../src/data/idle";

const T0 = 1_760_000_000_000;

class Env implements IdleDeps {
  w = T0;
  m = 1000;
  shown = true;
  tick: (() => void) | null = null;
  readonly target = new EventTarget();
  wall = () => this.w;
  mono = () => this.m;
  visible = () => this.shown;
  setInterval = (f: () => void) => ((this.tick = f), 1);
  clearInterval = () => {
    this.tick = null;
  };
  /** Both clocks move by `ms` (the monotonic one only if `monoToo`, as during sleep on some platforms). */
  pass(ms: number, monoToo = true) {
    this.w += ms;
    if (monoToo) this.m += ms;
    this.tick?.();
  }
  /** A trusted user event (isTrusted cannot be set on a synthetic one). */
  user(type: string) {
    const e = new Event(type);
    Object.defineProperty(e, "isTrusted", { value: true });
    this.target.dispatchEvent(e);
  }
}

function watch(env: Env, registeredAt = T0, expiresAt: number | null = null) {
  const locks: LockReason[] = [];
  const lock = new IdleLock(env, registeredAt, expiresAt, (r) => locks.push(r));
  return { lock, locks };
}

describe("viewing session limits", () => {
  it("locks after 15 minutes without interaction, not before", () => {
    const env = new Env();
    const { locks } = watch(env);
    env.pass(IDLE_MS - CHECK_MS);
    expect(locks).toEqual([]);
    env.pass(CHECK_MS);
    expect(locks).toEqual(["idle"]);
    // Once only, and the timer is gone.
    env.pass(IDLE_MS);
    expect(locks).toEqual(["idle"]);
    expect(env.tick).toBeNull();
  });

  it("interaction while visible moves the start of inactivity; synthetic events do not", () => {
    const env = new Env();
    const { locks } = watch(env);
    env.pass(10 * 60_000);
    env.user("keydown");
    env.pass(10 * 60_000);
    expect(locks).toEqual([]);
    env.target.dispatchEvent(new Event("pointerdown"));
    env.pass(5 * 60_000);
    expect(locks).toEqual(["idle"]);
  });

  it("a hidden tab gets no interaction: 15 minutes hidden locks on its return", () => {
    const env = new Env();
    const { locks } = watch(env);
    env.shown = false;
    env.user("keydown");
    // Timers stopped while hidden: no tick, only the return checks.
    env.w += IDLE_MS;
    env.m += IDLE_MS;
    expect(locks).toEqual([]);
    env.shown = true;
    env.target.dispatchEvent(new Event("visibilitychange"));
    expect(locks).toEqual(["idle"]);
  });

  it("an interaction after the limit passed does not revive the key", () => {
    const env = new Env();
    const { locks } = watch(env);
    env.w += IDLE_MS;
    env.m += IDLE_MS;
    env.user("pointerdown");
    expect(locks).toEqual(["idle"]);
  });

  it("locks 12 hours after the registration even while in use", () => {
    const env = new Env();
    const { locks } = watch(env, T0 - 60_000);
    for (let t = 0; t < SESSION_MS - 5 * 60_000; t += 5 * 60_000) {
      env.pass(5 * 60_000);
      env.user("wheel");
    }
    expect(locks).toEqual([]);
    env.pass(5 * 60_000);
    expect(locks).toEqual(["limit"]);
  });

  it("the server's expiry, when earlier, is reported as the expiry", () => {
    const env = new Env();
    const { locks } = watch(env, T0, T0 + 3600_000);
    for (let i = 0; i < 12; i++) {
      env.pass(5 * 60_000);
      env.user("keydown");
    }
    expect(locks).toEqual(["expired"]);
  });

  it("counts the larger of the two clocks; a wall clock set back locks", () => {
    // Sleep with a monotonic clock that stopped: the wall clock counts.
    const env = new Env();
    const a = watch(env);
    env.pass(IDLE_MS, false);
    expect(a.locks).toEqual(["idle"]);
    // The wall clock set back an hour: it does not extend the session.
    const env2 = new Env();
    const b = watch(env2);
    env2.w -= 3600_000;
    env2.tick?.();
    expect(b.locks).toEqual(["idle"]);
    expect(elapsed({ wall: 10, mono: 0 }, { wall: 5, mono: 99 })).toBe(Infinity);
  });

  it("a wall clock set back since the last check locks, even when still after the start", () => {
    const env = new Env();
    const { locks } = watch(env);
    env.pass(10 * 60_000);
    expect(locks).toEqual([]);
    env.w -= 60_000;
    env.tick?.();
    expect(locks).toEqual(["idle"]);
  });

  it("does not lock from its constructor; the owner's first check does", () => {
    const env = new Env();
    const locks: LockReason[] = [];
    const lock = new IdleLock(env, T0 - SESSION_MS, null, (r) => locks.push(r));
    expect(locks).toEqual([]);
    expect(lock.check()).toBe(false);
    expect(locks).toEqual(["limit"]);
  });

  it("stop() ends the watch without a lock", () => {
    const env = new Env();
    const { lock, locks } = watch(env);
    lock.stop();
    env.pass(SESSION_MS);
    expect(locks).toEqual([]);
  });

  it("lockReason: the order of the limits", () => {
    const s = { wall: T0, mono: 0 };
    const at = (ms: number) => ({ wall: T0 + ms, mono: ms });
    expect(lockReason(at(1000), at(0), s, null)).toBeNull();
    expect(lockReason(at(SESSION_MS), at(SESSION_MS - 1), s, null)).toBe("limit");
    expect(lockReason(at(SESSION_MS), at(SESSION_MS - 1), s, T0 + SESSION_MS)).toBe("expired");
    // A server expiry beyond the 12 hours (an older server, 24 hours) is the browser's limit.
    expect(lockReason(at(SESSION_MS), at(SESSION_MS - 1), s, T0 + 2 * SESSION_MS)).toBe("limit");
  });
});
