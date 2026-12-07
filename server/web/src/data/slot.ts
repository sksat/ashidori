// The tab's slot secret R (docs/design/browser-pairing-v1.md, 「同じタブの再登録」):
// a random value per registration that lets the next pairing in the same tab
// replace this registration instead of taking another of the user's 5
// viewer slots. The server stores only SHA-256("ashidori viewer slot v1" ‖ R)
// on the viewer; the next attempt sends R itself as `replaces`.
//
// R is not a credential: it authenticates nothing and reads nothing. Its
// only use is to have the server revoke this tab's previous viewer, in the
// transaction in which the user's app approved a new one for the same user.
// The key, the grant and the token are never stored; R is kept in
// sessionStorage, which lasts as long as the tab (a reload keeps it, closing
// the tab drops it), with the previous registration's expiry, after which
// it is dropped.
//
// A duplicated tab gets a copy of sessionStorage. Before it uses R, the page
// asks the other pages of this origin (BroadcastChannel) whether one of them
// is still registered under it; if so, R belongs to that tab, and this tab
// pairs without replacing anything.

import { fromBase64UrlExact, hex, toBase64Url } from "./bytes";
import { sha256 } from "./paircrypto";

export const SLOT_LABEL = "ashidori viewer slot v1";
const KEY = "ashidori.viewer.slot";
const CHANNEL = "ashidori-viewer-slot";
/** How long a page waits for another tab to say that it holds R. */
export const ASK_MS = 150;

export async function slotHashOf(r: Uint8Array): Promise<string> {
  const label = new TextEncoder().encode(SLOT_LABEL);
  const input = new Uint8Array(label.byteLength + r.byteLength);
  input.set(label, 0);
  input.set(r, label.byteLength);
  return hex(await sha256(input));
}

/** Where the previous registration's R comes from and goes to. */
export interface SlotKeeper {
  /** R of this tab's previous registration, unless it expired or another live tab holds it. */
  previous(): Promise<Uint8Array | null>;
  /** Keeps R of the registration that just completed, until `expiresAt` (ms, wall clock). */
  save(r: Uint8Array, expiresAt: number | null): void;
  /** Forgets R (登録の解除, a revoked or expired registration). */
  clear(): void;
  /** The R of the registration this page holds now (answered to other tabs), or null. */
  hold(r: Uint8Array | null): void;
}

interface Stored {
  r: string;
  exp: number | null;
}

function read(): Stored | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Stored;
    return typeof v.r === "string" && (v.exp === null || typeof v.exp === "number") ? v : null;
  } catch {
    return null;
  }
}

/** The tab's keeper: sessionStorage and a BroadcastChannel; both may be missing or blocked. */
export function tabSlot(now: () => number = () => Date.now()): SlotKeeper {
  let held: string | null = null;
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e: MessageEvent) => {
      const q = (e.data as { q?: unknown } | null)?.q;
      if (typeof q === "string" && held !== null && q === held) channel?.postMessage({ live: q });
    };
  } catch {
    channel = null;
  }

  /** Whether another page answers that it holds the registration of slot hash `h`. */
  function heldElsewhere(h: string): Promise<boolean> {
    const ch = channel;
    if (!ch) return Promise.resolve(false);
    return new Promise((resolve) => {
      let ask: BroadcastChannel | null = null;
      const done = (v: boolean) => {
        clearTimeout(timer);
        ask?.close();
        resolve(v);
      };
      const timer = setTimeout(() => done(false), ASK_MS);
      try {
        // A second object on the same channel: a page does not receive its own messages.
        ask = new BroadcastChannel(CHANNEL);
        ask.onmessage = (e: MessageEvent) => {
          if ((e.data as { live?: unknown } | null)?.live === h) done(true);
        };
        ask.postMessage({ q: h });
      } catch {
        done(false);
      }
    });
  }

  const keeper: SlotKeeper = {
    async previous() {
      const v = read();
      if (!v) return null;
      const r = fromBase64UrlExact(v.r, 32);
      if (!r || (v.exp !== null && now() >= v.exp)) {
        keeper.clear();
        return null;
      }
      const h = await slotHashOf(r);
      if (h === held) return r;
      return (await heldElsewhere(h)) ? null : r;
    },
    save(r, expiresAt) {
      try {
        sessionStorage.setItem(KEY, JSON.stringify({ r: toBase64Url(r), exp: expiresAt } satisfies Stored));
      } catch {
        // Storage blocked: the next pairing in this tab takes a slot of its own.
      }
    },
    clear() {
      try {
        sessionStorage.removeItem(KEY);
      } catch {
        // Nothing stored, or storage blocked.
      }
    },
    hold(r) {
      held = null;
      if (r) void slotHashOf(r).then((h) => (held = h));
    },
  };
  return keeper;
}

/** No keeper (tests, and pages without storage): every pairing takes a slot of its own. */
export const noSlot: SlotKeeper = {
  previous: async () => null,
  save() {},
  clear() {},
  hold() {},
};
