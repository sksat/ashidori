// The viewer: タイムライン (the list and the map of a day, week or month)
// and 端末 (docs/web-ui.md). Without a registration it shows the pairing steps.

import "./ui/styles.css";
import { Api, ApiError, ListingError } from "./data/api";
import { browserDeps } from "./data/pairing";
import { DEV_PANEL, pairingV1, Sessions, signOut, type ViewerSession } from "./data/session";
import { browserIdleDeps, IdleLock, type LockReason } from "./data/idle";
import { tabSlot } from "./data/slot";
import { ViewerStore } from "./data/store";
import type { Ctx, Section, State } from "./ui/context";
import { renderDevices } from "./ui/devices";
import { $, h, icon, installTooltips, replace } from "./ui/dom";
import { shortTime } from "./ui/format";
import { renderPairing, renderUnregistered, resetPairing, setPairing, unregisteredTitle, type UnregisteredReason } from "./ui/pairing";
import { disposeTimeline, ensureDays, refreshTimeline, renderTimeline } from "./ui/timeline";

const SECTIONS: [Section, string, string][] = [
  ["timeline", "タイムライン", "history"],
  ["devices", "端末", "phone"],
];
const TITLES: Record<Section, string> = { timeline: "タイムライン", devices: "端末" };

const state: State = {
  section: sectionFromHash(),
  unit: "day",
  device: null,
  key: "",
  sel: null,
  devSel: null,
  devOpen: false,
  load: { kind: "loading" },
  online: navigator.onLine,
};
/** Why the key is gone (the token got 401, or the page discarded it), until the user pairs again. */
let expired: false | UnregisteredReason = false;
/** The limits of the paired session in this page (data/idle.ts). */
let lock: { session: ViewerSession; watch: IdleLock } | null = null;
/** The tab's slot secret: a re-pairing in this tab replaces its previous registration (data/slot.ts). */
const slot = tabSlot();
setPairing(pairingV1({ ...browserDeps(), slot }));

/** `#devices` is 端末; anything else (also the former `#map`) is the timeline. */
function sectionFromHash(): Section {
  return location.hash.replace(/^#\/?/, "") === "devices" ? "devices" : "timeline";
}

const ctx: Ctx = {
  state,
  store: null,
  session: null,
  sessions: new Sessions(),
  render,
  go(section, focus = true) {
    state.section = section;
    state.devOpen = false;
    const hash = section === "timeline" ? "" : `#${section}`;
    if (location.hash !== hash || history.state) history.pushState(null, "", hash || location.pathname);
    render();
    if (focus) $<HTMLElement>("#h1")?.focus();
  },
  retry() {
    void start();
  },
  async unregister() {
    // The key and the token go first and the page shows it; a paired
    // browser then revokes its own device in the background (the dev stub
    // only forgets the key).
    await signOut(ctx.session, async () => {
      const cleared = forget();
      expired = false;
      render();
      await cleared;
    });
  },
  async signIn(s: ViewerSession) {
    if (discarded.has(s)) return;
    await ctx.sessions.save(s);
    // Its key may have been discarded while the save waited.
    if (discarded.has(s)) return;
    ctx.session = s;
    expired = false;
    await start();
  },
  paired(s, r) {
    paired = s;
    if (r) slot.save(r, s.expiresAt);
    slot.hold(r);
    // The key exists from now on, also while the page still shows 「登録しました」.
    return watch(s);
  },
};

/** Starts the limits of a paired session (dev sessions have none). */
/** Sessions whose key the page discarded: never signed in again. */
const discarded = new WeakSet<ViewerSession>();

/** Starts the limits of a paired session (dev sessions have none); false if they already passed. */
function watch(s: ViewerSession): boolean {
  if (discarded.has(s)) return false;
  if (lock?.session === s) return true;
  lock?.watch.stop();
  lock = null;
  if (s.source !== "pairing") return true;
  const w = new IdleLock(browserIdleDeps(), s.registeredAt, s.expiresAt, (r) => discard(s, r));
  lock = { session: s, watch: w };
  return w.check();
}

/**
 * A limit passed: the key and everything decrypted go at once and the page
 * says why; then the registration, of no use without the key, is revoked
 * in the background to free its slot.
 */
function discard(s: ViewerSession, reason: LockReason): void {
  discarded.add(s);
  if (lock?.session === s) lock = null;
  resetPairing();
  // A dialog left open (登録の解除) would keep the focus away from the lock state.
  for (const d of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) d.close();
  void signOut(s, async () => {
    const cleared = forget();
    expired = reason;
    render();
    $<HTMLElement>("#h1")?.focus();
    await cleared;
  });
}

/** The registration a pairing in this page completed (until the page unloads or it ends). */
let paired: ViewerSession | null = null;

/** Erases the key and everything decrypted (登録の解除, a revoked token). */
async function forget(): Promise<void> {
  lock?.watch.stop();
  lock = null;
  // This page holds no registration any more. The tab's slot secret stays:
  // if the revocation did not reach the server, the next pairing in this
  // tab replaces that registration (data/slot.ts; it expires with it).
  slot.hold(null);
  paired = null;
  ctx.store?.close();
  ctx.store = null;
  ctx.session = null;
  // Now, not at the next render: that one may wait for the storage below.
  disposeTimeline(true);
  state.device = null;
  state.key = "";
  state.sel = null;
  await ctx.sessions.clear();
}

function renderTop(): void {
  const registered = !!ctx.session;
  const link = (s: Section, label: string, ic: string, cls: string) =>
    h(
      "a",
      {
        class: cls,
        href: s === "timeline" ? "#" : `#${s}`,
        "aria-current": state.section === s ? "page" : null,
        onclick: (e: Event) => {
          e.preventDefault();
          ctx.go(s);
        },
      },
      cls === "tab" ? [icon(ic), label] : [h("span", { class: "pi" }, icon(ic)), label],
    );
  const themeBtn = h("button", { class: "themebtn", type: "button" });
  const showTheme = () => {
    const t = currentTheme();
    replace(themeBtn, icon(THEME_ICON[t]), h("span", null, THEME_LABEL[t]));
    themeBtn.setAttribute("aria-label", `配色: ${THEME_LABEL[t]}`);
  };
  showTheme();
  themeBtn.addEventListener("click", () => {
    cycleTheme();
    showTheme();
  });
  replace(
    $("#top")!,
    h(
      "div",
      { class: "top-in" },
      h("div", { class: "host" }, icon("pin"), h("span", null, location.hostname)),
      registered ? h("nav", { class: "tabs", "aria-label": "主要" }, SECTIONS.map(([s, l, i]) => link(s, l, i, "tab"))) : null,
      h("div", { class: "top-right" }, registered ? h("span", { class: "chip" }, "閲覧専用") : null, themeBtn),
    ),
  );
  const bnav = $("#bnav")!;
  bnav.hidden = !registered;
  replace(bnav, registered ? SECTIONS.map(([s, l, i]) => link(s, l, i, "")) : null);
}

/** The heights the timeline's full-screen layout leaves out. */
function measure(): void {
  const root = document.documentElement.style;
  root.setProperty("--toph", `${$("#top")!.offsetHeight}px`);
  root.setProperty("--bannerh", `${$("#banner")!.offsetHeight}px`);
  const bnav = $("#bnav")!;
  root.setProperty("--bnavh", `${getComputedStyle(bnav).display === "none" || bnav.hidden ? 0 : bnav.offsetHeight}px`);
}

function renderBanner(): void {
  const b = $("#banner")!;
  if (!state.online && ctx.store?.fetchedAt)
    replace(b, h("div", { class: "bar info", role: "status" }, icon("wifioff"), `オフライン: ${shortTime(ctx.store.fetchedAt)} 時点の内容`));
  else if (DEV_PANEL && ctx.session?.source === "dev") replace(b, h("div", { class: "bar dev" }, icon("key"), "開発用の登録で表示しています。"));
  else replace(b);
  measure();
}

function render(): void {
  renderTop();
  renderBanner();
  const main = $("#main")!;
  if (state.section !== "timeline" || !ctx.session) disposeTimeline();
  if (!ctx.session) {
    document.title = expired ? unregisteredTitle(expired) : "このブラウザを登録";
    if (expired) renderUnregistered({ ...ctx, go: () => ((expired = false), render()) }, main, expired);
    else renderPairing(ctx, main);
    return;
  }
  document.title = TITLES[state.section];
  if (state.section === "devices") renderDevices(ctx, main);
  else renderTimeline(ctx, main);
  measure();
}

function onStoreChange(): void {
  if (state.section === "timeline" && ctx.session) refreshTimeline(ctx);
  else render();
}

async function start(): Promise<void> {
  const s = ctx.session;
  if (!s) return render();
  if (!watch(s)) return;
  ctx.store?.close();
  const store = new ViewerStore(new Api({ token: s.token }), s.batchKey);
  ctx.store = store;
  state.load = { kind: "loading" };
  state.key = "";
  state.sel = null;
  render();
  store.addEventListener("progress", () => state.section === "timeline" && refreshTimeline(ctx));
  store.addEventListener("change", onStoreChange);
  store.addEventListener("unauthorized", () => {
    // A store the page left (a lock, another registration) changes nothing.
    if (ctx.store !== store) return;
    // The browser's registration was revoked or expired: erase the key, then guide to pairing.
    const reason = s.expiresAt !== null && Date.now() >= s.expiresAt ? "expired" : "revoked";
    void forget().then(() => {
      expired = reason;
      render();
    });
  });
  try {
    await store.init();
    if (ctx.store !== store) return;
    state.load = { kind: "ready" };
    render();
    await ensureDays(ctx, 7);
    if (ctx.store === store) onStoreChange();
  } catch (e) {
    if (ctx.store !== store || !ctx.session) return;
    state.load =
      e instanceof ApiError
        ? { kind: "error", message: "記録を読み込めませんでした。", status: e.status }
        : e instanceof ListingError
          ? { kind: "error", message: "サーバの一覧に不正な行があり、読み込みを中止しました。", status: null }
          : { kind: "error", message: "記録を読み込めませんでした。接続を確認してください。", status: null };
    render();
  }
}

// ---- theme: automatic, light or dark (per viewer, in localStorage) ----

const THEMES = ["auto", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];
const THEME_LABEL: Record<Theme, string> = { auto: "自動", light: "ライト", dark: "ダーク" };
const THEME_ICON: Record<Theme, string> = { auto: "theme", light: "sun", dark: "moon" };

function currentTheme(): Theme {
  try {
    const t = localStorage.getItem("theme");
    return t === "light" || t === "dark" ? t : "auto";
  } catch {
    return "auto";
  }
}

function applyTheme(t: Theme): void {
  if (t === "auto") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
}

function cycleTheme(): void {
  const next = THEMES[(THEMES.indexOf(currentTheme()) + 1) % THEMES.length]!;
  try {
    if (next === "auto") localStorage.removeItem("theme");
    else localStorage.setItem("theme", next);
  } catch {
    // Storage blocked: the choice lasts for this page only.
  }
  applyTheme(next);
}

// ---- boot ----

function shell(): void {
  document.body.append(
    h("a", { class: "sr-only", href: "#main" }, "本文へ移動"),
    h("header", { class: "top", id: "top" }),
    h("div", { class: "banner", id: "banner" }),
    h("main", { class: "wrap", id: "main" }),
    h("nav", { class: "bnav", id: "bnav", "aria-label": "主要" }),
    h("div", { class: "toasts", id: "toasts", role: "status", "aria-live": "polite" }),
    h("div", { class: "sr-only", id: "live", "aria-live": "polite" }),
  );
  installTooltips();
  addEventListener("popstate", () => {
    state.section = sectionFromHash();
    // A device's details on a phone are a history entry of their own.
    const dev = (history.state as { dev?: unknown } | null)?.dev;
    state.devOpen = state.section === "devices" && typeof dev === "string";
    if (state.devOpen) state.devSel = dev as string;
    render();
  });
  addEventListener("online", () => {
    state.online = true;
    renderBanner();
  });
  addEventListener("offline", () => {
    state.online = false;
    renderBanner();
  });
  // A page that is unloaded for good (a reload, a closed tab, another page in
  // this tab) takes the key with it: a registration from pairing is then of
  // no use, so the page revokes it to free its viewer slot. keepalive lets
  // the request outlive the page; it is best effort (a tab the browser or the
  // system discards gets no pagehide). A page kept in the back/forward cache
  // (persisted) keeps its key, and its registration.
  addEventListener("pagehide", (e: PageTransitionEvent) => {
    if (e.persisted) return;
    const s = ctx.session?.source === "pairing" ? ctx.session : paired;
    if (!s?.deviceId || !s.token) return;
    try {
      void fetch(`/v1/devices/${encodeURIComponent(s.deviceId)}/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${s.token}` },
        keepalive: true,
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      }).catch(() => {});
    } catch {
      // Nothing to do: the registration expires, and the next pairing in this tab replaces it.
    }
  });
  addEventListener("resize", measure);
}

async function boot(): Promise<void> {
  applyTheme(currentTheme());
  shell();
  ctx.session = await ctx.sessions.load();
  await start();
}

void boot();
