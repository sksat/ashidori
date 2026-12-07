// The viewing session's limits (docs/web-viewer.md, docs/design/browser-pairing-v1.md
// 「閲覧の時間」): the batch key stays in memory only, and the page discards it
// after 15 minutes without user interaction or 12 hours after the
// registration, whichever comes first. A hidden tab cannot be interacted
// with, so a tab hidden for 15 minutes counts as inactive.
//
// Time is measured on two clocks, and the larger elapsed time counts: the
// wall clock (it runs while a computer sleeps, where some platforms stop
// the monotonic clock) and the monotonic clock (setting the wall clock back
// does not extend it). A wall clock that went back locks as well. Timers
// are throttled or stopped in hidden tabs and during sleep, so the page
// checks again whenever it may have missed time (visible again, focus, back
// from the back/forward cache) besides a periodic check. This is not a
// security boundary against the user: the server ends the registration at
// its own expiry whatever this page's clocks say.

export const IDLE_MS = 15 * 60 * 1000;
export const SESSION_MS = 12 * 60 * 60 * 1000;
/** How often the page checks while it is open. */
export const CHECK_MS = 15 * 1000;
/** pointermove counts at most this often. */
const MOVE_MS = 5 * 1000;

/** No interaction for IDLE_MS; SESSION_MS since the registration; the server's expiry. */
export type LockReason = "idle" | "limit" | "expired";

/** A point in time on both clocks. */
export interface Stamp {
  wall: number;
  mono: number;
}

/** The time from `a` to `b`: the larger of the two clocks; Infinity if the wall clock went back. */
export function elapsed(a: Stamp, b: Stamp): number {
  if (b.wall < a.wall) return Infinity;
  return Math.max(b.wall - a.wall, b.mono - a.mono);
}

/**
 * The reason to discard the key at `now`, or null: the server's expiry (if
 * it comes before the 12 hours), SESSION_MS since `start`, or IDLE_MS since
 * the last interaction.
 */
export function lockReason(now: Stamp, lastActive: Stamp, start: Stamp, expiresAt: number | null): LockReason | null {
  const sinceStart = elapsed(start, now);
  // A wall clock that went back: the time cannot be told, the key goes as after inactivity.
  if (sinceStart === Infinity) return "idle";
  if (expiresAt !== null && now.wall >= expiresAt && expiresAt - start.wall <= SESSION_MS) return "expired";
  if (sinceStart >= SESSION_MS) return "limit";
  if (elapsed(lastActive, now) >= IDLE_MS) return "idle";
  return null;
}

export interface IdleDeps {
  wall(): number;
  mono(): number;
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  visible(): boolean;
  setInterval(f: () => void, ms: number): unknown;
  clearInterval(h: unknown): void;
}

export function browserIdleDeps(): IdleDeps {
  return {
    wall: () => Date.now(),
    mono: () => performance.now(),
    target: window,
    visible: () => document.visibilityState === "visible",
    setInterval: (f, ms) => setInterval(f, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  };
}

/** User interaction: what moves the inactivity's start. */
const ACTIVITY = ["pointerdown", "keydown", "wheel", "touchstart", "scroll"] as const;
/** When the page may have missed time: checked only, never counted as interaction. */
const RECHECK = ["visibilitychange", "focus", "pageshow"] as const;

/**
 * Watches one session from the moment its key exists. `onLock` runs once,
 * with the reason; `stop()` ends the watch without it (登録の解除, a revoked
 * registration, another session).
 */
export class IdleLock {
  private readonly start: Stamp;
  private lastActive: Stamp;
  private lastMove = -Infinity;
  /** The last time a check looked at the clocks: a wall clock behind it went back. */
  private lastSeen: Stamp;
  private readonly timer: unknown;
  private done = false;

  /** `registeredAt`: when the registration was made (wall clock); `expiresAt`: the server's expiry. */
  constructor(
    private readonly deps: IdleDeps,
    registeredAt: number,
    private readonly expiresAt: number | null,
    private readonly onLock: (reason: LockReason) => void,
  ) {
    const now = this.now();
    // The monotonic clock has no registration time: the start on it is as far back as the wall clock's.
    this.start = { wall: registeredAt, mono: now.mono - Math.max(0, now.wall - registeredAt) };
    this.lastActive = now;
    this.lastSeen = now;
    for (const t of ACTIVITY) deps.target.addEventListener(t, this.active, { capture: true, passive: true });
    deps.target.addEventListener("pointermove", this.move, { capture: true, passive: true });
    for (const t of RECHECK) deps.target.addEventListener(t, this.recheck, { capture: true });
    this.timer = deps.setInterval(this.recheck, CHECK_MS);
    // No check here: the owner calls check() once it holds this watch, so a
    // limit already passed is handled like any other.
  }

  private now(): Stamp {
    return { wall: this.deps.wall(), mono: this.deps.mono() };
  }

  /** Checks now; locks if a limit passed. Returns whether the session is still open. */
  check(): boolean {
    if (this.done) return false;
    const now = this.now();
    const back = now.wall < this.lastSeen.wall;
    this.lastSeen = now;
    const r = back ? "idle" : lockReason(now, this.lastActive, this.start, this.expiresAt);
    if (!r) return true;
    this.stop();
    this.onLock(r);
    return false;
  }

  private readonly recheck = (): void => {
    this.check();
  };

  private readonly active = (e: Event): void => {
    if (this.done || !e.isTrusted || !this.deps.visible()) return;
    // The check comes first: an interaction after a limit passed does not revive the key.
    if (this.check()) this.lastActive = this.now();
  };

  private readonly move = (e: Event): void => {
    const mono = this.deps.mono();
    if (mono - this.lastMove < MOVE_MS) return;
    this.lastMove = mono;
    this.active(e);
  };

  stop(): void {
    if (this.done) return;
    this.done = true;
    for (const t of ACTIVITY) this.deps.target.removeEventListener(t, this.active, { capture: true });
    this.deps.target.removeEventListener("pointermove", this.move, { capture: true });
    for (const t of RECHECK) this.deps.target.removeEventListener(t, this.recheck, { capture: true });
    this.deps.clearInterval(this.timer);
  }
}
