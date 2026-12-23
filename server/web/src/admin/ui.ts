// Parts of the admin page: in-page dialogs (no alert/confirm/prompt),
// toasts with an action, buttons that show their own progress and errors,
// and the code panel with its QR code and remaining time.

import { h, icon as viewerIcon } from "../ui/dom";
import { qrSvg } from "../ui/qr";
import { AdminError } from "./api";
import { displayCode, remaining } from "./model";

const SVG = "http://www.w3.org/2000/svg";

const ICONS: Record<string, string> = {
  invite: "M4 6h16v12H4zM4 7l8 6 8-6",
  checkin: "M12 22s7-7.5 7-13a7 7 0 0 0-14 0c0 5.5 7 13 7 13zM9 9.5l2 2 4-4",
  settings:
    "M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM19.4 13a7.6 7.6 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.5 7.5 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.5 7.5 0 0 0 1.7-1l2.4 1 2-3.4z",
  back: "M15 6l-6 6 6 6",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  logout: "M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10",
  close: "M6 6l12 12M18 6 6 18",
  browser: "M3 5h18v14H3zM3 9h18M6 7h.01M8.5 7h.01",
  // Light and dark halves (the viewer's icon reads as a "D").
  theme: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 7.5h5.5M12 12h6.8M12 16.5h5.5",
};

/** The viewer's icons (ui/dom.ts) and a few of the admin page's own. */
export function icon(name: string, cls = ""): SVGSVGElement {
  if (!(name in ICONS)) return viewerIcon(name, cls);
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", `ic ${cls}`.trim());
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const p = document.createElementNS(SVG, "path");
  p.setAttribute("d", ICONS[name]!);
  svg.appendChild(p);
  return svg;
}

/** One sentence for a failed request: the cause and what to do (docs/web-ui.md 文言 8). */
export function errText(e: unknown): string {
  if (!(e instanceof AdminError)) return "操作を完了できませんでした。再読み込みしてください。";
  if (e.status === null) return "サーバに接続できませんでした。接続を確かめて再試行してください。";
  if (e.signedOut) return "サインインの期限が切れました。再度サインインしてください。";
  const known: Record<string, string> = {
    "username taken": "このユーザー名はすでに使われています。",
    "invalid username": "ユーザー名は英小文字・数字・_ の 3〜20 文字です。",
    "invalid quotaBytes": "容量の値が正しくありません。",
    "user is disabled": "停止中のユーザーには発行できません。再開してから発行してください。",
    "invite already used": "この招待はすでに使われています。",
    "too many requests": "発行が続いたため、一時的に止めています。しばらくしてから再試行してください。",
    "server misconfigured": "サーバの設定に不備があるため、実行できません。サーバの設定を確かめてください。",
  };
  if (known[e.code]) return known[e.code]!;
  if (e.status === 404) return "対象が見つかりません。一覧を更新してください。";
  return "操作を完了できませんでした。再試行してください。";
}

/** The error in place: a sentence with a small HTTP status. */
export function errLine(e: unknown, id?: string): HTMLElement {
  const status = e instanceof AdminError && e.status !== null ? e.status : null;
  return h(
    "p",
    { class: "ferr", role: "alert", id: id ?? null },
    icon("alert"),
    h("span", null, errText(e), status !== null ? h("small", { class: "adm-http" }, ` HTTP ${status}`) : null),
  );
}

/**
 * Runs `fn` from a button: the button reads `busy` and cannot be pressed
 * again until the server answers; a failure is shown right after the
 * button's group (`slot`), not in a toast.
 */
export async function run(btn: HTMLButtonElement, busy: string, slot: HTMLElement, fn: () => Promise<void>): Promise<boolean> {
  if (btn.getAttribute("aria-busy") === "true") return false;
  const label = btn.textContent;
  const kids = [...btn.childNodes];
  btn.setAttribute("aria-busy", "true");
  btn.replaceChildren(h("span", { class: "spin adm-spin", "aria-hidden": "true" }), busy);
  slot.replaceChildren();
  try {
    await fn();
    return true;
  } catch (e) {
    if (!(e instanceof FieldError)) slot.replaceChildren(errLine(e));
    return false;
  } finally {
    btn.removeAttribute("aria-busy");
    if (btn.isConnected) btn.replaceChildren(...kids);
    else btn.textContent = label;
  }
}

// ---- dialogs ----

/** Already shown at its field; nothing more to show. */
class FieldError extends Error {}

function trapFocus(dlg: HTMLDialogElement): void {
  dlg.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const items = [...dlg.querySelectorAll<HTMLElement>("button, input, select, textarea, a[href]")].filter(
      (el) => !el.hasAttribute("disabled") && el.offsetParent !== null,
    );
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  });
}

interface DialogBase {
  title: string;
  /** The action's name (「停止」「取り消す」) and its in-progress form (「停止中」). */
  action: string;
  busy: string;
  danger?: boolean;
}

/**
 * A modal dialog in the page: focus stays inside (Tab wraps), Esc and
 * キャンセル close it, and focus returns to what opened it. `run` is the
 * request; while it runs the action button shows `busy`, and a failure
 * stays in the dialog. Resolves true once `run` succeeded.
 */
function dialog(opts: DialogBase & { body: Node[]; initial?: HTMLInputElement; run: () => Promise<void> }): Promise<boolean> {
  return new Promise((resolve) => {
    const prev = document.activeElement as HTMLElement | null;
    const cancel = h("button", { class: "btn ghost", type: "button" }, "キャンセル");
    const ok = h("button", { class: `btn ${opts.danger ? "danger-fill" : "primary"}`, type: "submit" }, opts.action);
    const slot = h("div", { class: "adm-dlgerr" });
    const titleId = `dlg-${Math.random().toString(36).slice(2)}`;
    const form = h("form", { class: "dlg", novalidate: true }, h("h2", { id: titleId }, opts.title), opts.body, slot, h("div", { class: "acts" }, cancel, ok));
    const dlg = h("dialog", { "aria-labelledby": titleId, class: "adm-dialog" }, form);
    let done = false;
    const close = (v: boolean) => {
      if (done) return;
      done = true;
      dlg.close();
      dlg.remove();
      if (prev?.isConnected) prev.focus();
      resolve(v);
    };
    // While the request runs, the dialog stays: its result must reach the caller.
    const busy = () => ok.getAttribute("aria-busy") === "true";
    cancel.addEventListener("click", () => busy() || close(false));
    dlg.addEventListener("cancel", (e) => {
      e.preventDefault();
      if (!busy()) close(false);
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (busy()) return;
      cancel.setAttribute("disabled", "");
      void run(ok, opts.busy, slot, opts.run).then((success) => {
        cancel.removeAttribute("disabled");
        if (success) close(true);
      });
    });
    trapFocus(dlg);
    document.body.appendChild(dlg);
    dlg.showModal();
    if (opts.initial) {
      opts.initial.focus();
      opts.initial.select();
    } else cancel.focus();
  });
}

/** Confirms an action with its consequences (1-3 items); キャンセル has the initial focus. */
export function confirmAction(opts: DialogBase & { items: string[]; run: () => Promise<void> }): Promise<boolean> {
  return dialog({ ...opts, body: [h("ul", null, opts.items.map((i) => h("li", null, i)))] });
}

/** Asks for one value: a labelled field, its rule always shown, checked on submit and by the server. */
export function askValue(
  opts: DialogBase & {
    label: string;
    hint: string;
    value: string;
    check: (v: string) => string | null;
    run: (v: string) => Promise<void>;
  },
): Promise<boolean> {
  const fid = `f-${Math.random().toString(36).slice(2)}`;
  const input = h("input", {
    class: "field adm-input",
    id: fid,
    value: opts.value,
    autocomplete: "off",
    autocapitalize: "none",
    spellcheck: "false",
    "aria-describedby": `${fid}-hint`,
  });
  const err = h("div", { id: `${fid}-err` });
  const setErr = (msg: string | null) => {
    err.replaceChildren(msg ? h("p", { class: "ferr" }, icon("alert"), h("span", null, msg)) : "");
    input.setAttribute("aria-invalid", msg ? "true" : "false");
    input.setAttribute("aria-describedby", msg ? `${fid}-err ${fid}-hint` : `${fid}-hint`);
  };
  let touched = false;
  input.addEventListener("blur", () => {
    if (touched) setErr(opts.check(input.value));
  });
  input.addEventListener("input", () => {
    touched = true;
    // A corrected value clears its error at once: clearing it on blur would
    // move the buttons under the finger that is pressing one.
    if (err.hasChildNodes() && opts.check(input.value) === null) setErr(null);
  });
  const body = [h("div", null, h("label", { class: "flabel", for: fid }, opts.label), input, h("p", { class: "hint", id: `${fid}-hint` }, opts.hint), err)];
  return dialog({
    ...opts,
    body,
    initial: input,
    run: async () => {
      const msg = opts.check(input.value);
      setErr(msg);
      if (msg) {
        input.focus();
        throw new FieldError();
      }
      try {
        await opts.run(input.value);
      } catch (e) {
        // A server error about the value goes to the field, as a client one does.
        if (e instanceof AdminError && ["username taken", "invalid username", "invalid quotaBytes"].includes(e.code)) {
          setErr(errText(e));
          input.focus();
          throw new FieldError();
        }
        throw e;
      }
    },
  });
}

// ---- toasts ----

/**
 * A short sentence at the bottom, for 6 seconds (paused while hovered or
 * focused), with an optional action such as 「元に戻す」, which the page
 * also offers in place (WCAG 2.2.1).
 */
export function toast(text: string, action?: { label: string; run: () => Promise<void> }): void {
  const box = document.getElementById("toasts");
  if (!box) return;
  const t = h("div", { class: "toast" }, icon("check"), h("span", null, text));
  if (action) {
    const b = h("button", { class: "linkbtn adm-toastbtn", type: "button" }, action.label);
    b.addEventListener("click", () => {
      b.setAttribute("disabled", "");
      void action.run().finally(() => t.remove());
    });
    t.appendChild(b);
  }
  box.appendChild(t);
  let left = 6000;
  let since = Date.now();
  let paused = false;
  const pause = () => {
    if (!paused) left -= Date.now() - since;
    paused = true;
  };
  const resume = () => {
    paused = false;
    since = Date.now();
  };
  t.addEventListener("mouseenter", pause);
  t.addEventListener("mouseleave", resume);
  t.addEventListener("focusin", pause);
  t.addEventListener("focusout", resume);
  const tick = () => {
    if (!t.isConnected) return;
    if (!paused && left - (Date.now() - since) <= 0) return t.remove();
    setTimeout(tick, 250);
  };
  setTimeout(tick, 250);
}

// ---- time ----

/** A short time with the exact one on hover and focus (the viewer's tooltip, ui/dom.ts). */
export function timeTip(rel: string, abs: string, t: number): HTMLElement {
  if (rel === abs) return h("time", { datetime: new Date(t).toISOString() }, rel);
  return h("time", { class: "tt", tabindex: 0, datetime: new Date(t).toISOString(), "data-tip": abs }, rel, h("span", { class: "sr-only" }, `（${abs}）`));
}

/** Text that counts down to `until` (updated every second by the page's ticker). */
export function countdown(until: number, now = Date.now()): HTMLElement {
  return h("span", { class: "num", "data-until": until }, `残り ${remaining(until, now) ?? "0:00"}`);
}

/** Updates every countdown; calls `expired` once one of them has run out. */
export function tickCountdowns(expired: () => void, now = Date.now()): void {
  let out = false;
  for (const el of document.querySelectorAll<HTMLElement>("[data-until]")) {
    const left = remaining(Number(el.dataset.until), now);
    if (left === null) out = true;
    else el.textContent = `残り ${left}`;
  }
  if (out) expired();
}

// ---- the issued code ----

export interface CodePanel {
  title: string;
  code: string;
  link: string;
  expiresAt: number;
  qrLabel: string;
  note?: string;
  onClose: () => void;
  /** Shown when the code has expired: the way to a new one. */
  reissue?: { label: string; run: (btn: HTMLButtonElement, slot: HTMLElement) => void };
}

/**
 * A code with its registration link and QR code, the time left and
 * 「1 回限り」. Once expired, the code, link and QR code are gone and only the
 * way to a new one is left.
 */
export function codePanel(p: CodePanel, now = Date.now()): HTMLElement {
  const close = h("button", { class: "iconbtn adm-close", type: "button", "aria-label": "閉じる" }, icon("close"));
  close.addEventListener("click", p.onClose);
  const head = h("div", { class: "adm-issued-head" }, h("h3", null, p.title), close);
  if (remaining(p.expiresAt, now) === null) {
    const slot = h("div");
    const again = p.reissue ? h("button", { class: "btn tonal", type: "button" }, p.reissue.label) : null;
    again?.addEventListener("click", () => p.reissue!.run(again, slot));
    return h(
      "section",
      { class: "adm-issued expired", "aria-label": p.title },
      head,
      h("p", { class: "adm-expired" }, icon("info"), "期限が切れました。"),
      again ? h("div", { class: "adm-acts" }, again) : null,
      slot,
    );
  }
  const copy = h("button", { class: "btn ghost sm", type: "button" }, icon("copy"), "リンクをコピー");
  const copied = h("span", { class: "adm-copied", role: "status" });
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(p.link);
      copied.textContent = "コピーしました";
    } catch {
      copied.textContent = "コピーできませんでした";
    }
    setTimeout(() => (copied.textContent = ""), 3000);
  });
  return h(
    "section",
    { class: "adm-issued", "aria-label": p.title },
    head,
    h(
      "div",
      { class: "adm-issued-body" },
      h("div", { class: "adm-qr" }, qrSvg(p.link, p.qrLabel)),
      h(
        "div",
        { class: "adm-issued-text" },
        h("p", { class: `codebig adm-code${p.code.length > 8 ? " long" : ""}`}, displayCode(p.code)),
        h("p", { class: "adm-meta" }, countdown(p.expiresAt, now), h("span", { "aria-hidden": "true" }, " · "), "1 回限り"),
        h("p", { class: "adm-link mono anywhere" }, p.link),
        h("div", { class: "adm-acts" }, copy, copied),
        p.note ? h("p", { class: "hint" }, p.note) : null,
      ),
    ),
  );
}
