// The admin page at /admin/ (docs/web-ui.md 管理): ユーザー (a list, then
// each user's detail with their devices, and 招待), 共有チェックイン and サーバの
// 設定. The same tokens and components as the viewer, its theme choice, and
// a sidebar that becomes a bottom bar on a phone. Location records are not
// here: the admin cannot read them.

import "../ui/styles.css";
import "./admin.css";
import { $, h, installTooltips, replace } from "../ui/dom";
import { AdminError, api, setSignedOutHandler } from "./api";
import { configProblems } from "./model";
import { icon, tickCountdowns } from "./ui";
import { type Data, type Route, type View, renderView } from "./views";

// 招待 is a page of ユーザー (its button 「ユーザーを招待」), not a section of the menu.
const SECTIONS: Array<[Route["section"], string, string]> = [
  ["users", "ユーザー", "users"],
  ["checkins", "共有チェックイン", "checkin"],
  ["settings", "サーバの設定", "settings"],
];

let data: Data | null = null;
let loadError: unknown = null;
let signedOut = false;

function parseRoute(): Route {
  const parts = location.hash.replace(/^#\/?/, "").split("/");
  const section = parts[0];
  if (section === "users" && parts[1]) return { section: "users", user: decodeURIComponent(parts[1]) };
  if (section === "invites" || section === "checkins" || section === "settings") return { section };
  return { section: "users" };
}

export function hrefOf(r: Route): string {
  return r.section === "users" && r.user ? `#/users/${encodeURIComponent(r.user)}` : `#/${r.section}`;
}

let route = parseRoute();

const view: View = {
  get data() {
    return data;
  },
  get route() {
    return route;
  },
  go(r: Route) {
    const hash = hrefOf(r);
    if (location.hash !== hash) history.pushState(null, "", hash);
    route = r;
    render(true);
  },
  href: hrefOf,
  async refresh() {
    data = await loadAll();
    render(false);
  },
  render: () => render(false),
};

async function loadAll(): Promise<Data> {
  const [users, devices, invites, checkins, settings] = await Promise.all([
    api.users(),
    api.devices(),
    api.invites(),
    api.checkins(),
    api.settings(),
  ]);
  return { users, devices, invites, checkins, settings, at: Date.now() };
}

// ---- top bar, navigation, banners ----

function renderTop(): void {
  const s = data?.settings;
  const themeBtn = h("button", { class: "iconbtn", type: "button", "aria-label": "配色", "data-tip": themeLabel() }, icon("theme"));
  themeBtn.addEventListener("click", () => {
    cycleTheme();
    themeBtn.setAttribute("data-tip", themeLabel());
  });
  replace(
    $("#top")!,
    h(
      "div",
      { class: "top-in adm-top" },
      h("div", { class: "host" }, icon("pin"), h("span", null, location.hostname), h("span", { class: "pill op" }, "管理")),
      h(
        "p",
        { class: "chip adm-private" },
        icon("lock"),
        h("span", null, "位置の記録は本人の端末だけが読めます"),
      ),
      h(
        "div",
        { class: "top-right" },
        s ? h("span", { class: "adm-who muted anywhere" }, s.admin.email) : null,
        s?.admin.via === "access" ? h("a", { class: "btn ghost sm", href: "/cdn-cgi/access/logout" }, icon("logout"), "サインアウト") : null,
        h("a", { class: "iconbtn", href: "/", "aria-label": "タイムライン", "data-tip": "タイムライン" }, icon("history")),
        themeBtn,
      ),
    ),
  );
  document.documentElement.style.setProperty("--toph", `${$("#top")!.offsetHeight}px`);
}

function navLinks(cls: string): HTMLElement[] {
  return SECTIONS.map(([section, label, ic]) => {
    const current = route.section === section || (section === "users" && route.section === "invites");
    const a = h(
      "a",
      { class: cls, href: hrefOf({ section }), "aria-current": current ? "page" : null },
      cls === "adm-navlink" ? [icon(ic), h("span", null, label)] : [h("span", { class: "pi" }, icon(ic)), h("span", null, label)],
    );
    a.addEventListener("click", (e) => {
      e.preventDefault();
      view.go({ section });
    });
    return a;
  });
}

function renderBanner(): void {
  const b = $("#banner")!;
  const bars: HTMLElement[] = [];
  if (signedOut)
    bars.push(
      h(
        "div",
        { class: "bar warn", role: "alert" },
        icon("alert"),
        h("span", { class: "grow" }, "サインインの期限が切れました。"),
        h("a", { class: "btn tonal sm", href: "/admin/" + location.hash }, "再度サインイン"),
      ),
    );
  if (data)
    for (const p of configProblems(data.settings))
      bars.push(
        h(
          "div",
          { class: "bar warn" },
          icon("alert"),
          h("span", { class: "grow" }, p),
          route.section === "settings" ? null : h("a", { class: "linkbtn", href: hrefOf({ section: "settings" }) }, "サーバの設定"),
        ),
      );
  replace(b, bars);
}

const TITLES: Record<Route["section"], string> = { users: "ユーザー", invites: "ユーザーを招待", checkins: "共有チェックイン", settings: "サーバの設定" };

function render(focus: boolean): void {
  // A re-render (a refresh, an expired code) keeps the focus on the same control.
  const keep = focus ? "" : (document.activeElement as HTMLElement | null)?.id ?? "";
  renderTop();
  renderBanner();
  replace($("#side")!, h("nav", { class: "adm-nav", "aria-label": "管理" }, navLinks("adm-navlink")));
  replace($("#bnav")!, navLinks(""));
  const main = $("#main")!;
  if (loadError) {
    document.title = "管理";
    replace(
      main,
      h(
        "div",
        { class: "errpanel" },
        icon("xcirc"),
        h(
          "div",
          { class: "grow" },
          h("h1", { class: "adm-h1 adm-errh", tabindex: -1, id: "h1" }, "読み込めませんでした"),
          h("p", null, loadErrorText(loadError)),
          loadError instanceof AdminError && loadError.status !== null ? h("small", null, `HTTP ${loadError.status}`) : null,
        ),
        h("button", { class: "btn primary", type: "button", onclick: () => void boot() }, "再試行"),
      ),
    );
  } else if (!data) {
    document.title = "管理";
    replace(main, skeleton());
  } else {
    const title = renderView(view, main);
    document.title = `${title ?? TITLES[route.section]} - 管理`;
  }
  if (focus) $<HTMLElement>("#h1")?.focus();
  else if (keep && document.activeElement === document.body) document.getElementById(keep)?.focus();
}

function loadErrorText(e: unknown): string {
  if (e instanceof AdminError && e.status === null) return "サーバに接続できませんでした。接続を確かめて再試行してください。";
  if (e instanceof AdminError && e.signedOut) return "サインインの期限が切れました。再度サインインしてください。";
  return "管理の情報を読み込めませんでした。再試行してください。";
}

function skeleton(): HTMLElement {
  // Not shown at all for loads under 300 ms (docs/web-ui.md 状態の表し方).
  const box = h(
    "div",
    { class: "adm-skel", "aria-busy": "true", "aria-label": "読み込み中" },
    h("div", { class: "skel sk-line h" }),
    h("div", { class: "skel sk-line row" }),
    h("div", { class: "skel sk-line row" }),
    h("div", { class: "skel sk-line row" }),
  );
  box.hidden = true;
  setTimeout(() => (box.hidden = false), 300);
  return box;
}

// ---- theme: the viewer's choice (localStorage "theme"), auto, light or dark ----

const THEMES = ["auto", "light", "dark"] as const;
type Theme = (typeof THEMES)[number];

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

function themeLabel(): string {
  return { auto: "配色: 自動", light: "配色: ライト", dark: "配色: ダーク" }[currentTheme()];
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
    h("div", { class: "adm-layout" }, h("div", { class: "adm-side", id: "side" }), h("main", { class: "adm-main", id: "main" })),
    h("nav", { class: "bnav adm-bnav", id: "bnav", "aria-label": "管理" }),
    h("div", { class: "toasts", id: "toasts", role: "status", "aria-live": "polite" }),
  );
  installTooltips();
  addEventListener("popstate", () => {
    route = parseRoute();
    render(true);
  });
  addEventListener("resize", () => document.documentElement.style.setProperty("--toph", `${$("#top")!.offsetHeight}px`));
  // Remaining times; an expired code is then taken off the screen.
  setInterval(() => tickCountdowns(() => render(false)), 1000);
  setSignedOutHandler(() => {
    if (signedOut) return;
    signedOut = true;
    renderBanner();
  });
}

async function boot(): Promise<void> {
  loadError = null;
  render(false);
  try {
    data = await loadAll();
  } catch (e) {
    loadError = e;
  }
  render(false);
}

applyTheme(currentTheme());
shell();
void boot();
