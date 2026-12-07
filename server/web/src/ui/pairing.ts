// ペアリング (docs/web-ui.md, docs/design/browser-pairing-v1.md): the page a
// browser without a registration shows. A heading says what it is for, three
// short steps say what to do in the app, and the attempt starts at once: the
// QR code (wide screens) or the code (phone width, where the app is often on
// the same phone and types it) is there without another click. Then both
// show the same four words; the user approves in the app and presses
// 「一致する」 here.
// Once an app claimed the code, the page shows what the user's viewer slots
// mean for this registration (the cap, or the replacement of this tab's
// previous registration), before the approval.
// Mismatch, expiry and failure discard the temporary key and offer one
// 「最初からやり直す」. Dev builds add a panel that registers with a pasted
// device token and batch key; production builds do not contain it.

import { SESSION_MS } from "../data/idle";
import { atCap, type EndReason, type PairingEvent, type ViewerSlots } from "../data/pairing";
import { DEV_PANEL, devSession, pairingV1, type KeyStorage, type Pairing, type PairingControl, type ViewerSession } from "../data/session";
import { viewerQrUri } from "../data/viewerqr";
import type { Ctx } from "./context";
import { $, announce, h, icon, replace, toast } from "./dom";
import { absTime, fmtDur } from "./format";
import { qrSvg } from "./qr";

const CODE_RE = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{8}$/;

/** Hyphens, spaces and case do not matter; I, L and O read as 1, 1 and 0 (Crockford). */
export function normalizeCode(s: string): string {
  return s.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
}

/** "ABCD2345" → "ABCD-2345". */
export function displayCode(code: string): string {
  return CODE_RE.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

/** Remaining time as the page shows it: "9:58". */
export function fmtLeft(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** A viewer slot's remaining time: 「残り 42分」. */
export function fmtSlotLeft(until: number, now: number): string {
  return `残り ${fmtDur(Math.max(0, until - now))}`;
}

let pairing: Pairing = pairingV1();

/** For tests, and for the page, which adds the tab's slot keeper (main.ts). */
export function setPairing(p: Pairing): void {
  pairing = p;
}

/** The steps the page lists; `narrow` is the wording at phone width. */
export const STEPS = [
  { wide: "アプリで「設定」›「サーバ同期」›「ブラウザでも見る」を押す", narrow: null },
  { wide: "「QR コードを読み取る」で右の QR コードを読み取る", narrow: "「コードを入力」で下のコードを入力する" },
  { wide: "両方に出る 4 語が同じなら、アプリで「承認」、ここで「一致する」を押す", narrow: null },
] as const;

/** The step (1 to 3) the user is at; 4 when done. */
export function stepOf(v: View): number {
  if (v.k === "done") return 4;
  if (v.k === "words") return 3;
  if (v.k === "code" && v.claimed) return 3;
  return 1;
}

/**
 * The QR code's text for this page's origin, or null if the origin cannot
 * be put in it (the code still works).
 */
export function qrText(origin: string, e: { id: string; code: string; commit: Uint8Array }): string | null {
  try {
    return viewerQrUri(origin, e.id, e.code, e.commit);
  } catch {
    return null;
  }
}

export type View =
  /** Nothing started yet: the page starts an attempt when it renders. */
  | { k: "idle" }
  | { k: "code"; code: string | null; qr: string | null; claimed: boolean }
  | { k: "words"; words: string[]; scope: string; ttl: number; waiting: boolean; limit: boolean }
  | { k: "done"; session: ViewerSession }
  | { k: "ended"; reason: EndReason };

let view: View = { k: "idle" };
let control: PairingControl | null = null;
let slots: ViewerSlots | null = null;
/** Whether 「詳しく」 is open (kept across re-renders). */
let optInOpen = false;
const REPLACE_TEXT = "このブラウザの前の登録は、登録の完了時に解除します。";
let ticker: ReturnType<typeof setInterval> | null = null;
let announced = new Set<number>();
let lastCtx: Ctx | null = null;

function stopTicker(): void {
  if (ticker !== null) clearInterval(ticker);
  ticker = null;
}

/** Updates the countdown and the slots' remaining times each second; announces only at 1 minute and 30 seconds. */
function startTicker(): void {
  stopTicker();
  announced = new Set();
  ticker = setInterval(() => {
    if (!control) return stopTicker();
    const left = control.remainingMs();
    for (const el of document.querySelectorAll("[data-left]")) el.textContent = fmtLeft(left);
    const now = Date.now();
    for (const el of document.querySelectorAll<HTMLElement>("[data-until]")) el.textContent = fmtSlotLeft(Number(el.dataset.until), now);
    const sr = $("#pair-left-sr");
    for (const mark of [60_000, 30_000]) {
      if (left <= mark && left > mark - 1000 && !announced.has(mark) && sr) {
        announced.add(mark);
        sr.textContent = mark === 60_000 ? "残り 1 分です。" : "残り 30 秒です。";
      }
    }
  }, 1000);
}

/**
 * Renders `next`. `focus` moves the focus to the panel's heading; otherwise
 * a control that had it (marked with data-fk) gets it back after the page
 * was rebuilt, so an update (the slots, the claim) never drops it.
 */
function show(next: View, focus = true): void {
  view = next;
  if (next.k === "ended" || next.k === "done" || next.k === "idle") {
    stopTicker();
    control = null;
  }
  const fk = (document.activeElement as HTMLElement | null)?.dataset?.fk;
  lastCtx?.render();
  if (focus) $<HTMLElement>("#pair-h")?.focus();
  else if (fk) $<HTMLElement>(`[data-fk="${fk}"]`)?.focus();
}

function onEvent(attempt: PairingControl, e: PairingEvent): void {
  // Events of an attempt that the page has left are discarded.
  if (attempt !== control) return;
  switch (e.kind) {
    case "code":
      // The code appears where the focus already is (the page's heading): not moved.
      show({ k: "code", code: e.code, qr: qrText(location.origin, e), claimed: false }, false);
      break;
    case "claimed":
      if (view.k === "code") show({ ...view, claimed: true }, false);
      break;
    case "viewers": {
      // Said once when it changes; the box itself is not a live region (its times tick).
      const was = slots ? (atCap(slots) ? "cap" : slots.replaces ? "replace" : "") : "";
      slots = e.viewers;
      const now = atCap(slots) ? "cap" : slots.replaces ? "replace" : "";
      if (now !== was) announce(now === "cap" ? `記録を読めるブラウザが上限（${slots.max} 台）に達しています。` : now === "replace" ? REPLACE_TEXT : "");
      show(view, false);
      break;
    }
    case "words":
      show({ k: "words", words: e.words, scope: e.scope, ttl: e.ttl, waiting: false, limit: false });
      break;
    case "waiting":
      if (view.k === "words") show({ ...view, waiting: true, limit: false }, false);
      $<HTMLElement>("#pair-wait")?.focus();
      break;
    case "limit":
      if (view.k === "words") show({ ...view, waiting: true, limit: true }, false);
      $<HTMLElement>("#pair-wait")?.focus();
      break;
    case "done":
      // Limits that already passed discard the key at once; the lock state is shown instead.
      if (lastCtx && !lastCtx.paired(e.session, e.slot)) return;
      show({ k: "done", session: e.session });
      break;
    case "ended":
      show({ k: "ended", reason: e.reason });
      break;
  }
}

/** Starts a new attempt, leaving any earlier one; `render` re-renders the page. */
function begin(render = true): void {
  const prev = control;
  if (prev) void prev.cancel();
  view = { k: "code", code: null, qr: null, claimed: false };
  slots = null;
  let self: PairingControl | null = null;
  const queued: PairingEvent[] = [];
  self = pairing.start((e) => (self ? onEvent(self, e) : queued.push(e)));
  control = self;
  for (const e of queued) onEvent(self, e);
  startTicker();
  if (render) {
    show(view, false);
    $<HTMLElement>("#h1")?.focus();
  }
}

function optIn(): HTMLElement {
  const more = h(
    "ul",
    { hidden: true, id: "optin-more" },
    h("li", null, `配信元: ${location.host}`),
    h("li", null, "この同期グループの、過去と今後に同期する記録を読めます。期限はサーバから取得できる期間です。持ち出された鍵は期限後や登録解除後も使えます。"),
    h("li", null, "サーバの管理者がページを改変すると、記録を読まれる可能性があります。"),
    h("li", null, "登録はいつでも解除できます。"),
  );
  more.hidden = !optInOpen;
  const btn = h("button", { class: "linkbtn", type: "button", "aria-expanded": String(optInOpen), "aria-controls": "optin-more", "data-fk": "optin" }, "詳しく");
  btn.addEventListener("click", () => {
    optInOpen = !optInOpen;
    more.hidden = !optInOpen;
    btn.setAttribute("aria-expanded", String(optInOpen));
  });
  return h("div", { class: "optin pair-note" }, h("b", null, "ブラウザでも見る"), h("p", null, "アプリだけで見る場合より、保護は弱くなります。", btn), more);
}

/** The three steps, with the one the user is at marked. */
function steps(step: number): HTMLElement {
  return h(
    "ol",
    { class: "psteps", "aria-label": "手順" },
    STEPS.map((s, i) => {
      const n = i + 1;
      const done = step > n;
      return h(
        "li",
        { "aria-current": step === n ? "step" : null, class: done ? "done" : "" },
        h("span", { class: "n", "aria-hidden": "true" }, done ? icon("check") : String(n)),
        h("span", null, s.narrow ? [h("span", { class: "wide-only" }, s.wide), h("span", { class: "narrow-only" }, s.narrow)] : s.wide),
        done ? h("span", { class: "sr-only" }, "（済み）") : null,
      );
    }),
  );
}

function heading(text: string): HTMLElement {
  return h("h2", { id: "pair-h", tabindex: -1 }, text);
}

function countdown(): HTMLElement {
  return h(
    "p",
    { class: "pleft" },
    "残り ",
    h("span", { "data-left": "", class: "num", "aria-hidden": "true" }, fmtLeft(control?.remainingMs() ?? 0)),
    h("span", { id: "pair-left-sr", class: "sr-only", role: "status" }),
  );
}

/**
 * The period the browser can read for: what the app chose, at most 12 hours
 * (the server caps a 24-hour choice of released apps; data/idle.ts).
 */
export const ttlLabel = (ttl: number) => {
  const s = Math.min(ttl, SESSION_MS / 1000);
  return s % 3600 === 0 ? `${s / 3600}時間` : `${Math.round(s / 60)}分`;
};

/**
 * What the user's viewer slots mean for this registration, once an app
 * claimed the code: the cap (with how to free a slot, and each slot's
 * remaining time once the app approved), or the replacement of this tab's
 * previous registration. Nothing while there is room.
 */
export function slotNote(v: ViewerSlots | null, now: number, limited = false): HTMLElement | null {
  if (!v) return null;
  if (!atCap(v)) {
    return v.replaces ? h("p", { class: "pstate" }, icon("info"), REPLACE_TEXT) : null;
  }
  const list = v.slots
    ? h(
        "ul",
        { class: "slotlist", "aria-label": "登録中のブラウザ" },
        v.slots.map((until, i) =>
          h("li", null, h("span", null, `ブラウザ ${i + 1}`), h("span", { class: "num", "data-until": String(until) }, fmtSlotLeft(until, now))),
        ),
      )
    : v.nextFreeAt !== null
      ? h("p", { class: "slotnext" }, "次の期限切れ: ", h("span", { class: "num", "data-until": String(v.nextFreeAt) }, fmtSlotLeft(v.nextFreeAt, now)))
      : null;
  return h(
    "div",
    { class: "capwarn", id: limited ? "pair-wait" : null, tabindex: limited ? -1 : null },
    h("p", { class: "capwarn-h" }, icon("alert"), `記録を読めるブラウザが上限（${v.max} 台）に達しています`),
    h("p", null, "空きを作るには、アプリの「ブラウザでも見る」でほかのブラウザを終了します。期限が切れた分も空きます。"),
    list,
    limited ? h("p", { class: "pstate" }, icon("info"), "空きができると登録を続けます。") : null,
  );
}

function copyButton(code: string | null): HTMLElement {
  return h(
    "button",
    {
      class: "btn tonal",
      type: "button",
      disabled: !code,
      "data-fk": "copy",
      onclick: async () => {
        if (!code) return;
        try {
          await navigator.clipboard.writeText(code);
          toast("コードをコピーしました");
        } catch {
          toast("コピーできませんでした。コードを入力してください。");
        }
      },
    },
    "コピー",
  );
}

function codeStep(v: Extract<View, { k: "code" }>): HTMLElement {
  const code = v.code;
  return h(
    "section",
    { class: "card ppanel", "aria-busy": code ? null : "true", "aria-label": "QR コードとコード" },
    h(
      "div",
      { class: "pcode" },
      h(
        "div",
        { class: "pcode-qr" },
        h("p", { class: "hint narrow-only" }, "別の端末のアプリで読み取る場合"),
        h("div", { class: "qrshow" }, v.qr ? qrSvg(v.qr, "アプリで読み取る QR コード") : h("span", { class: "qrwait" }, code ? "QR コードを表示できません。コードを入力してください。" : "準備しています")),
      ),
      h(
        "div",
        { class: "pcode-code" },
        h("p", { class: "hint wide-only" }, "読み取れない場合はコードを入力"),
        h("p", { class: "hint narrow-only" }, "アプリに入力するコード"),
        h("div", { class: "codeshow" }, h("span", { class: "codebig", "aria-label": code ? `コード ${code.split("").join(" ")}` : "コードを準備しています" }, code ? displayCode(code) : "····-····"), copyButton(code)),
        code ? countdown() : null,
      ),
    ),
    v.claimed ? h("p", { class: "pstate", role: "status" }, icon("okcirc"), "アプリで受け付けました。4 語を準備しています。") : null,
    slotNote(slots, Date.now()),
    h("div", { class: "formact" }, h("button", { class: "btn ghost", type: "button", "data-fk": "abort", onclick: () => void abandon() }, "中止する")),
  );
}

function wordsStep(v: Extract<View, { k: "words" }>): HTMLElement {
  // A server that does not report the slots (a Worker rolled back before
  // migration 0009's code): the page cannot see a slot free up, so the user retries.
  const legacyLimit = v.limit && !slots;
  const acts = legacyLimit
    ? [
        h(
          "p",
          { class: "pstate", id: "pair-wait", tabindex: -1, role: "alert" },
          icon("alert"),
          "記録を読めるブラウザが上限（5 台）に達しています。アプリでほかのブラウザを終了してから、再試行してください。",
        ),
        h(
          "div",
          { class: "formact" },
          h("button", { class: "btn primary", type: "button", "data-fk": "retry", onclick: () => control?.retry() }, "再試行"),
          h("button", { class: "btn danger", type: "button", "data-fk": "abort", onclick: () => void control?.mismatch() }, "中止する"),
        ),
      ]
    : v.waiting
    ? [
        v.limit ? null : h("p", { class: "pstate", id: "pair-wait", tabindex: -1, role: "status" }, icon("info"), "アプリでの承認待ち"),
        h("div", { class: "formact" }, h("button", { class: "btn danger", type: "button", "data-fk": "abort", onclick: () => void control?.mismatch() }, "中止する")),
      ]
    : [
        h(
          "div",
          { class: "formact" },
          h("button", { class: "btn primary", type: "button", "data-fk": "confirm", onclick: () => control?.confirm() }, "一致する"),
          h("button", { class: "btn danger", type: "button", "data-fk": "mismatch", onclick: () => void control?.mismatch() }, "一致しない"),
        ),
      ];
  return h(
    "section",
    { class: "card ppanel", "aria-labelledby": "pair-h" },
    heading("確認コードの照合"),
    h("p", null, "アプリに表示された 4 語と一致するか確認してください。"),
    h("ol", { class: "sas", lang: "ja" }, v.words.map((w) => h("li", null, w))),
    h(
      "div",
      { class: "kv" },
      h("dl", null, h("dt", null, "範囲"), h("dd", null, v.scope === "batch-v1" ? "すべての記録の閲覧" : v.scope), h("dt", null, "期限"), h("dd", null, ttlLabel(v.ttl)), h("dt", null, "無操作時"), h("dd", null, "15 分で閉じる")),
    ),
    countdown(),
    slotNote(slots, Date.now(), v.limit),
    ...acts,
  );
}

function doneStep(ctx: Ctx, v: Extract<View, { k: "done" }>): HTMLElement {
  return h(
    "section",
    { class: "card ppanel", "aria-labelledby": "pair-h" },
    heading("登録しました"),
    h("p", { class: "pstate" }, icon("okcirc"), "このブラウザで記録を見られます。"),
    h(
      "div",
      { class: "kv" },
      h(
        "dl",
        null,
        h("dt", null, "鍵の保存"),
        h("dd", null, "このページを閉じるまで"),
        h("dt", null, "期限"),
        h("dd", null, `${absTime(Math.min(v.session.expiresAt ?? Infinity, v.session.registeredAt + SESSION_MS))} まで`),
        h("dt", null, "無操作時"),
        h("dd", null, "15 分で閉じる"),
      ),
    ),
    h(
      "div",
      { class: "formact" },
      h(
        "button",
        {
          class: "btn primary",
          type: "button",
          onclick: async () => {
            const s = v.session;
            view = { k: "idle" };
            await ctx.signIn(s);
            ctx.go("timeline");
          },
        },
        "タイムラインを開く",
      ),
    ),
  );
}

const ENDED: Record<EndReason, [string, string]> = {
  mismatch: ["中止しました", "確認コードが一致しなかったため、中止しました。一時的な鍵は破棄しました。"],
  aborted: ["中止されました", "アプリまたはサーバで中止されました。一時的な鍵は破棄しました。"],
  expired: ["時間切れです", "時間切れのため中止し、一時的な鍵を破棄しました。"],
  failed: ["登録できませんでした", "受け取った内容を確認できなかったため、中止しました。一時的な鍵は破棄しました。"],
  cancelled: ["中止しました", "一時的な鍵は破棄しました。"],
};

function endedStep(v: Extract<View, { k: "ended" }>): HTMLElement {
  const [title, text] = ENDED[v.reason];
  return h(
    "section",
    { class: "card ppanel", "aria-labelledby": "pair-h" },
    h("div", { class: "errpanel" }, icon(v.reason === "expired" ? "alert" : "xcirc"), h("div", { class: "grow" }, heading(title), h("p", null, text))),
    h("div", { class: "formact" }, h("button", { class: "btn primary", type: "button", onclick: () => begin() }, "最初からやり直す")),
  );
}

async function abandon(): Promise<void> {
  const c = control;
  control = null;
  stopTicker();
  if (c) await c.cancel();
  show({ k: "ended", reason: "cancelled" });
}

/** Dev builds only (import.meta.env.DEV): register with a pasted token and batch key. */
function devPanel(ctx: Ctx): HTMLElement | null {
  if (!DEV_PANEL) return null;
  const token = h("input", { id: "dev-token", class: "field", autocomplete: "off", spellcheck: "false" });
  const key = h("textarea", { id: "dev-key", class: "field", rows: 2, autocomplete: "off", spellcheck: "false" });
  const err = h("p", { class: "ferr", hidden: true, role: "alert" });
  let storage: KeyStorage = "tab";
  const radio = (v: KeyStorage, label: string) =>
    h("label", { class: "radio" }, h("input", { type: "radio", name: "dev-ks", value: v, checked: v === storage, onchange: () => (storage = v) }), label);
  const form = h(
    "form",
    { novalidate: true },
    h("label", { for: "dev-token", class: "flabel" }, "端末トークン"),
    token,
    h("p", { class: "hint" }, "43 文字の base64url。登録済みの端末のものを使います。"),
    h("label", { for: "dev-key", class: "flabel" }, "バッチ鍵"),
    key,
    h("p", { class: "hint" }, "32 バイト。16 進 64 文字または base64。"),
    h("fieldset", null, h("legend", null, "鍵の保存"), radio("tab", "このタブを閉じるまで"), radio("browser", "このブラウザに保存")),
    err,
    h("div", { class: "formact" }, h("button", { class: "btn primary", type: "submit" }, "開発用に登録")),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const s = await devSession(token.value, key.value, storage);
      key.value = "";
      token.value = "";
      const c = control;
      control = null;
      stopTicker();
      if (c) await c.cancel();
      view = { k: "idle" };
      await ctx.signIn(s);
    } catch (x) {
      err.hidden = false;
      replace(err, icon("xcirc"), x instanceof Error ? x.message : "登録できませんでした。");
    }
  });
  return h(
    "section",
    { class: "card ppanel devpanel", "aria-labelledby": "dev-h" },
    h("h2", { id: "dev-h" }, "開発用の登録"),
    h("p", { class: "hint" }, "開発用のビルドだけに表示します。本番のビルドには含まれません。"),
    form,
  );
}

export function renderPairing(ctx: Ctx, main: HTMLElement): void {
  lastCtx = ctx;
  // The first visit (and 「再登録」) starts an attempt at once: the QR code
  // and the code need no extra click. A prerendered page waits until shown.
  if (view.k === "idle") {
    const doc = document as Document & { prerendering?: boolean };
    if (doc.prerendering) {
      doc.addEventListener("prerenderingchange", () => view.k === "idle" && lastCtx?.render(), { once: true });
    } else begin(false);
  }
  const v = view;
  const body =
    v.k === "idle" || v.k === "code"
      ? codeStep(v.k === "code" ? v : { k: "code", code: null, qr: null, claimed: false })
      : v.k === "words"
        ? wordsStep(v)
        : v.k === "done"
          ? doneStep(ctx, v)
          : endedStep(v);
  replace(
    main,
    h(
      "div",
      { class: "pair" },
      h("div", { class: "pair-intro" }, h("h1", { id: "h1", tabindex: -1 }, "アプリの記録をこのブラウザで見る"), v.k === "ended" ? null : steps(stepOf(v))),
      h("div", { class: "pair-main" }, body),
      v.k === "done" ? null : optIn(),
      v.k === "idle" || v.k === "code" ? devPanel(ctx) : null,
    ),
  );
}

export type UnregisteredReason = "revoked" | "expired" | "idle" | "limit";

const UNREGISTERED: Record<UnregisteredReason, string> = {
  revoked: "このブラウザの登録は解除されました",
  expired: "このブラウザの登録の期限が切れました",
  idle: "操作がなかったため、記録を閉じました",
  limit: "登録から 12 時間たったため、記録を閉じました",
};

/** The title of the page while it shows `reason`. */
export const unregisteredTitle = (reason: UnregisteredReason): string =>
  reason === "idle" || reason === "limit" ? "記録を閉じました" : reason === "expired" ? "登録の期限切れ" : "登録の解除";

/** Forgets a completed pairing that was not opened yet (its key was discarded). */
export function resetPairing(): void {
  const c = control;
  control = null;
  stopTicker();
  if (c) void c.cancel();
  view = { k: "idle" };
}

/**
 * The key is gone: the registration was revoked or expired on the server,
 * or the page discarded the key itself (no interaction for 15 minutes, 12
 * hours since the registration). A calm state with one way back.
 */
export function renderUnregistered(ctx: Ctx, main: HTMLElement, reason: UnregisteredReason = "revoked"): void {
  replace(
    main,
    h(
      "div",
      { class: "pair solo" },
      h(
        "section",
        { class: "card ppanel pair-main" },
        h(
          "div",
          { class: "lockpanel" },
          icon("lock"),
          h("div", { class: "grow" }, h("h1", { id: "h1", tabindex: -1 }, UNREGISTERED[reason]), h("p", null, "鍵はこのブラウザから消去しました。")),
        ),
        h("div", { class: "formact" }, h("button", { class: "btn primary", type: "button", onclick: () => ctx.go("timeline") }, "もう一度登録")),
      ),
    ),
  );
}
