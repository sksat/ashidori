// The admin page's screens. Each renders from the lists loaded together
// (Data); after a change the page reloads them and renders again, so what
// is shown is always the server's answer (no optimistic updates).

import { h, replace } from "../ui/dom";
import { type AdminDevice, type AdminUser, api, type Invite, type Settings, type SharedCheckin } from "./api";
import {
  activeBrowsers,
  ago,
  attention,
  devicesOf,
  fmtBytes,
  fmtCount,
  gibText,
  hourly,
  howRegistered,
  inviteLink,
  isBytes,
  legacyHint,
  LIMIT_LABELS,
  limitOf,
  matchUser,
  nameOf,
  normalizeUsername,
  pairLink,
  parseGib,
  percent,
  quotaOf,
  remaining,
  sortUsers,
  type UserSort,
  WARN_PERCENT,
  ymd,
  ymdhm,
} from "./model";
import { askValue, codePanel, confirmAction, icon, run, timeTip, toast } from "./ui";

export interface Data {
  users: AdminUser[];
  devices: AdminDevice[];
  invites: Invite[];
  checkins: SharedCheckin[];
  settings: Settings;
  at: number;
}

export type Route = { section: "users"; user?: string } | { section: "invites" | "checkins" | "settings" };

export interface View {
  readonly data: Data | null;
  readonly route: Route;
  go(r: Route): void;
  href(r: Route): string;
  /** Reloads the lists and renders again. */
  refresh(): Promise<void>;
  render(): void;
}

// ---- state of the screens (kept across re-renders) ----

const ui = {
  q: "",
  status: "all" as "all" | "active" | "disabled",
  sort: "created" as UserSort,
  pairing: null as null | { userId: string; code: string; expiresAt: number },
  showInactive: new Set<string>(),
  invite: null as null | { id: string; code: string; expiresAt: number; link: string },
  inviteDays: 7,
  inviteFilter: "pending" as "pending" | "all",
  checkinUser: "",
};

/** Renders the route into `main`; returns the page title when it is not the section's. */
export function renderView(v: View, main: HTMLElement): string | undefined {
  const d = v.data!;
  const r = v.route;
  if (r.section === "users" && r.user) {
    const u = d.users.find((x) => x.id === r.user);
    replace(main, u ? userDetail(v, d, u) : notFound(v));
    return u ? nameOf(u) : "ユーザーが見つかりません";
  }
  if (r.section === "invites") replace(main, invites(v, d));
  else if (r.section === "checkins") replace(main, checkins(v, d));
  else if (r.section === "settings") replace(main, settings(d.settings));
  else replace(main, users(v, d));
  return undefined;
}

// ---- common parts ----

const h1 = (text: string, ...rest: Array<Node | string | null>) => h("div", { class: "adm-head" }, h("h1", { class: "adm-h1", id: "h1", tabindex: -1 }, text), ...rest);

function link(v: View, r: Route, ...children: Array<Node | string>): HTMLAnchorElement {
  return linkC(v, r, null, ...children);
}

function linkC(v: View, r: Route, cls: string | null, ...children: Array<Node | string>): HTMLAnchorElement {
  const a = h("a", { href: v.href(r), class: cls }, ...children);
  a.addEventListener("click", (e) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    v.go(r);
  });
  return a;
}

const statusPill = (u: AdminUser) => (u.status === "active" ? h("span", { class: "pill ok" }, "有効") : h("span", { class: "pill bad" }, "停止中"));

function lastSeen(t: number | null, now: number): HTMLElement {
  if (t === null) return h("span", { class: "muted" }, "なし");
  const x = hourly(t, now);
  return timeTip(x.rel, x.abs, t);
}

function exact(t: number, now: number): HTMLElement {
  return timeTip(ago(t, now), ymdhm(t), t);
}

function usage(bytes: number, limit: number | null, meter = true): HTMLElement {
  const p = percent(bytes, limit);
  const warn = p !== null && p >= WARN_PERCENT;
  return h(
    "span",
    { class: `adm-use${warn ? " warn" : ""}` },
    h("span", { class: "num" }, warn ? icon("alert") : null, fmtBytes(bytes), p !== null ? h("span", { class: "muted" }, ` ${p}%`) : null),
    meter && p !== null ? h("span", { class: "meter", "aria-hidden": "true" }, h("i", { css: { "--w": `${Math.min(100, Math.max(p, bytes > 0 ? 1 : 0))}%` } })) : null,
  );
}

/** Reloads after a change; a failed reload is said in a toast (the change itself succeeded). */
async function reload(v: View): Promise<void> {
  try {
    await v.refresh();
  } catch {
    toast("一覧を更新できませんでした。再読み込みしてください。");
  }
}

function notFound(v: View): HTMLElement {
  return h(
    "div",
    null,
    linkC(v, { section: "users" }, "btn ghost sm adm-back", icon("back"), "ユーザー"),
    h(
      "div",
      { class: "empty" },
      icon("info"),
      h("h1", { class: "adm-h1", id: "h1", tabindex: -1 }, "ユーザーが見つかりません"),
      link(v, { section: "users" }, "ユーザーの一覧へ"),
    ),
  );
}

// ---- ユーザー ----

function users(v: View, d: Data): HTMLElement {
  const now = d.at;
  const s = d.settings;
  const maxTotal = limitOf(s, "MAX_TOTAL_BYTES");
  const browsers = activeBrowsers(d.devices, now);
  const items = attention(d.users, s);
  const pending = d.invites.filter((i) => i.status === "pending").length;

  const todo = h(
    "section",
    { class: "card adm-todo", "aria-labelledby": "todo-h" },
    h("h2", { id: "todo-h", class: "adm-h2" }, "要対応"),
    items.length === 0
      ? h("p", { class: "adm-ok" }, icon("okcirc"), "問題はありません。")
      : h(
          "ul",
          { class: "adm-todolist" },
          items.map((a) =>
            h(
              "li",
              { class: a.level },
              icon("alert"),
              h("span", { class: "grow" }, a.text),
              a.to === "settings"
                ? link(v, { section: "settings" }, "サーバの設定")
                : link(v, { section: "users", user: a.to.user }, "詳細"),
            ),
          ),
        ),
  );

  const counts = { all: d.users.length, active: d.users.filter((u) => u.status === "active").length, disabled: 0 };
  counts.disabled = counts.all - counts.active;
  const list = h("ul", { class: "adm-list adm-users", id: "user-list" });
  const count = h("p", { class: "adm-count", role: "status" });
  const fill = () => {
    const shown = sortUsers(d.users, ui.sort).filter((u) => matchUser(u, ui.q) && (ui.status === "all" || u.status === ui.status));
    count.textContent = `${fmtCount(shown.length)} 人`;
    replace(
      list,
      h(
        "li",
        { class: "adm-lhead", "aria-hidden": "true" },
        h("span", null, "ユーザー名"),
        h("span", null, "端末"),
        h("span", null, "使用量"),
        h("span", null, "最終アクセス"),
        h("span"),
      ),
      shown.length === 0
        ? h("li", { class: "adm-none" }, "該当するユーザーはいません。")
        : shown.map((u) => {
            const hint = legacyHint(u);
            return h(
              "li",
              null,
              link(
                v,
                { section: "users", user: u.id },
                h("span", { class: "adm-c adm-name" }, h("b", { class: u.username ? null : "muted" }, nameOf(u)), statusPill(u), hint ? h("small", { class: "muted anywhere" }, hint) : null),
                h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, "端末"), h("span", { class: "num" }, `アプリ ${u.deviceCount} · ブラウザ ${browsers.get(u.id) ?? 0}`)),
                h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, "使用量"), usage(u.storageBytes, quotaOf(u, s))),
                h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, "最終アクセス"), h("span", null, u.lastSeenAt === null ? "なし" : hourly(u.lastSeenAt, now).rel)),
                icon("chevR", "adm-chev"),
              ),
            );
          }),
    );
  };
  fill();

  const search = h("input", { class: "field", type: "search", id: "user-q", value: ui.q, autocomplete: "off" });
  search.addEventListener("input", () => {
    ui.q = search.value;
    fill();
  });
  const seg = h(
    "div",
    { class: "seg", role: "group", "aria-label": "状態" },
    (
      [
        ["all", "すべて"],
        ["active", "有効"],
        ["disabled", "停止中"],
      ] as const
    ).map(([k, label]) => {
      const b = h("button", { type: "button", id: `user-st-${k}`, "aria-pressed": ui.status === k ? "true" : "false" }, `${label} ${counts[k]}`);
      b.addEventListener("click", () => {
        ui.status = k;
        for (const x of seg.querySelectorAll("button")) x.setAttribute("aria-pressed", x === b ? "true" : "false");
        fill();
      });
      return b;
    }),
  );
  const sort = h(
    "select",
    { class: "field", id: "user-sort" },
    (
      [
        ["created", "登録順"],
        ["name", "ユーザー名"],
        ["lastSeen", "最終アクセス"],
        ["usage", "使用量"],
      ] as const
    ).map(([k, label]) => h("option", { value: k, selected: ui.sort === k }, label)),
  );
  sort.addEventListener("change", () => {
    ui.sort = sort.value as UserSort;
    fill();
  });

  return h(
    "div",
    { class: "adm-page" },
    h1(
      "ユーザー",
      h(
        "p",
        { class: "adm-sum num" },
        `${fmtCount(s.usage.userCount)} 人 · 保存量 ${fmtBytes(s.usage.totalBytes)}`,
        maxTotal !== null ? ` / ${fmtBytes(maxTotal)}` : "",
      ),
      pending > 0 ? linkC(v, { section: "invites" }, "btn ghost", `未使用の招待 ${fmtCount(pending)} 件`) : null,
      linkC(v, { section: "invites" }, "btn primary", icon("plus"), "ユーザーを招待"),
    ),
    todo,
    h(
      "div",
      { class: "adm-tools" },
      h("label", { class: "adm-field" }, h("span", null, "検索"), search),
      seg,
      h("label", { class: "adm-field" }, h("span", null, "並べ替え"), sort),
      count,
    ),
    list,
  );
}

// ---- ユーザーの詳細 ----

function userDetail(v: View, d: Data, u: AdminUser): HTMLElement {
  const now = d.at;
  const name = nameOf(u);
  const quota = quotaOf(u, d.settings);
  const own = u.quotaBytes != null;
  const active = u.status === "active";
  const hint = legacyHint(u);

  // Actions: the pairing code and the username. Errors go right below them.
  const slot = h("div", { class: "adm-slot" });
  const issue = (btn: HTMLButtonElement, where: HTMLElement) =>
    void run(btn, "発行中", where, async () => {
      const r = await api.pairingCode(u.id);
      ui.pairing = { userId: u.id, ...r };
      v.render();
      document.getElementById("issued-h")?.focus();
    });
  const pairBtn = h("button", { class: "btn tonal", type: "button", id: "pair-btn" }, icon("key"), "ペアリングコードを発行");
  pairBtn.addEventListener("click", () => issue(pairBtn, slot));
  const nameBtn = h("button", { class: "btn ghost", type: "button", id: "name-btn" }, u.username ? "ユーザー名を変更" : "ユーザー名を設定");
  nameBtn.addEventListener("click", () => void rename(v, u));
  const quotaBtn = h("button", { class: "btn ghost sm", type: "button", id: "quota-btn" }, "容量を変更");
  quotaBtn.addEventListener("click", () => void changeQuota(v, d, u));
  const resetSlot = h("div", { class: "adm-slot" });
  const resetBtn = h("button", { class: "btn ghost sm", type: "button", id: "quota-reset" }, "既定値に戻す");
  resetBtn.addEventListener("click", () => void run(resetBtn, "変更中", resetSlot, async () => {
      await api.setQuota(u.id, null);
      await quotaChanged(v, u, null);
      document.getElementById("quota-btn")?.focus();
    }));

  const p = ui.pairing && ui.pairing.userId === u.id ? ui.pairing : null;
  const panel = p
    ? codePanel(
        {
          title: "ペアリングコード",
          code: p.code,
          link: pairLink(location.origin, p.code),
          expiresAt: p.expiresAt,
          qrLabel: `${name} のペアリングコードの QR コード`,
          note: "登録した端末では、復旧コードの入力が必要です。",
          onClose: () => {
            ui.pairing = null;
            v.render();
            document.getElementById("pair-btn")?.focus();
          },
          reissue: { label: "再発行", run: (btn, where) => issue(btn, where) },
        },
        Date.now(),
      )
    : null;
  panel?.querySelector("h3")?.setAttribute("id", "issued-h");
  panel?.querySelector("h3")?.setAttribute("tabindex", "-1");

  const facts = h(
    "section",
    { class: "card kv", "aria-label": "概要" },
    h(
      "dl",
      { class: "adm-dl" },
      h("dt", null, "使用量"),
      h("dd", null, usage(u.storageBytes, quota), h("small", { class: "muted num" }, ` ファイル ${fmtCount(u.batchCount)}`)),
      h("dt", null, "容量"),
      h(
        "dd",
        null,
        h(
          "div",
          { class: "adm-quota" },
          h("span", { class: "num", id: "quota" }, quota !== null ? fmtBytes(quota) : "不正"),
          own ? h("span", { class: "pill pri" }, "個別の設定") : h("span", { class: "pill off" }, "既定値"),
          // A Worker before migration 0010 (after a rollback, with this page still open) has no such route.
          u.quotaBytes !== undefined ? quotaBtn : null,
          own ? resetBtn : null,
        ),
        resetSlot,
      ),
      h("dt", null, "最終アクセス"),
      h("dd", null, lastSeen(u.lastSeenAt, now)),
      h("dt", null, "登録"),
      h("dd", null, timeTip(ymd(u.createdAt), ymdhm(u.createdAt), u.createdAt), ` · ${howRegistered(u.createdBy)}`),
      u.email ? [h("dt", null, "メールアドレス"), h("dd", { class: "anywhere" }, u.email)] : null,
      !active && u.disabledAt !== null ? [h("dt", null, "停止"), h("dd", null, exact(u.disabledAt, now))] : null,
    ),
  );

  // Danger zone at the end: stop, or resume.
  const zoneSlot = h("div", { class: "adm-slot" });
  const zoneBtn = active
    ? h("button", { class: "btn danger", type: "button", id: "stop-btn" }, "ユーザーを停止")
    : h("button", { class: "btn tonal", type: "button", id: "stop-btn" }, "ユーザーを再開");
  zoneBtn.addEventListener("click", () => void (active ? stop(v, u) : run(zoneBtn, "再開中", zoneSlot, () => resume(v, u))));

  return h(
    "div",
    { class: "adm-page" },
    linkC(v, { section: "users" }, "btn ghost sm adm-back", icon("back"), "ユーザー"),
    h1(name, statusPill(u), hint ? h("span", { class: "muted anywhere" }, hint) : null),
    h("div", { class: "adm-acts" }, active ? pairBtn : null, nameBtn),
    slot,
    panel,
    facts,
    devicesCard(v, d, u, now),
    h(
      "section",
      { class: "card", "aria-labelledby": "uci-h" },
      h("div", { class: "cardhead" }, h("h2", { id: "uci-h" }, "共有チェックイン"), h("span", { class: "muted num" }, `${fmtCount(u.sharedCheckinCount)} 件`)),
      checkinList(v, d, d.checkins.filter((c) => c.user.id === u.id), false),
    ),
    h(
      "section",
      { class: "card adm-danger", "aria-labelledby": "zone-h" },
      h("h2", { id: "zone-h", class: "sr-only" }, active ? "ユーザーの停止" : "ユーザーの再開"),
      h("div", { class: "zone" }, h("p", null, active ? "すべての端末で同期と閲覧ができなくなります。" : "停止中です。再開すると端末が再び同期できます。"), zoneBtn),
      zoneSlot,
    ),
  );
}

function devicesCard(v: View, d: Data, u: AdminUser, now: number): HTMLElement {
  const devs = devicesOf(d.devices, u.id, now);
  const revokeBtn = (dev: AdminDevice) => {
    const b = h("button", { class: "btn danger sm", type: "button", id: `rv-${dev.id}` }, "登録を取り消す");
    b.addEventListener("click", () => void revoke(v, dev));
    return b;
  };
  const row = (dev: AdminDevice, title: Node[], cells: Array<[string, Node | string]>, action: Node | null, cls = "") =>
    h(
      "li",
      { class: `adm-drow ${cls}`.trim() },
      h("span", { class: "adm-c adm-name" }, ...title),
      cells.map(([k, val]) => h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, k), val)),
      h("span", { class: "adm-c adm-act" }, action),
    );
  const inactiveOpen = ui.showInactive.has(u.id);
  const toggle = h(
    "button",
    { class: "btn ghost sm", type: "button", id: "inactive-btn", "aria-expanded": inactiveOpen ? "true" : "false", "aria-controls": "inactive-list" },
    inactiveOpen ? "隠す" : "表示",
  );
  toggle.addEventListener("click", () => {
    if (ui.showInactive.has(u.id)) ui.showInactive.delete(u.id);
    else ui.showInactive.add(u.id);
    v.render();
  });
  const empty = devs.apps.length === 0 && devs.browsers.length === 0;
  return h(
    "section",
    { class: "card", "aria-labelledby": "dev-h" },
    h("div", { class: "cardhead" }, h("h2", { id: "dev-h" }, "端末")),
    h(
      "ul",
      { class: "adm-list adm-devs" },
      h("li", { class: "adm-lhead", "aria-hidden": "true" }, h("span", null, "名前"), h("span", null, "登録"), h("span", null, "最終アクセス"), h("span")),
      empty ? h("li", { class: "adm-none" }, "登録されている端末はありません。") : null,
      devs.apps.map((dev) =>
        row(dev, [icon("phone"), h("b", { class: "anywhere" }, dev.name)], [["登録", timeTip(ymd(dev.createdAt), ymdhm(dev.createdAt), dev.createdAt)], ["最終アクセス", lastSeen(dev.lastSeenAt, now)]], revokeBtn(dev)),
      ),
      devs.browsers.length > 0
        ? h(
            "li",
            { class: "adm-group" },
            h("span", { class: "adm-name" }, icon("browser"), h("b", null, "ブラウザ"), h("span", { class: "pill op num" }, `有効 ${devs.browsers.length}`)),
          )
        : null,
      devs.browsers.map((dev) =>
        row(
          dev,
          [h("span", { class: "num" }, `残り ${remaining(dev.expiresAt!, now)}`)],
          [["登録", exact(dev.createdAt, now)], ["最終アクセス", lastSeen(dev.lastSeenAt, now)]],
          revokeBtn(dev),
          "adm-sub",
        ),
      ),
      devs.inactive.length > 0
        ? h(
            "li",
            { class: "adm-group adm-more" },
            h("span", { class: "adm-name muted num" }, `取り消し済み・期限切れ ${devs.inactive.length}`),
            toggle,
          )
        : null,
    ),
    inactiveOpen && devs.inactive.length > 0
      ? h(
          "ul",
          { class: "adm-list adm-devs adm-inactive", id: "inactive-list", "aria-label": "取り消し済み・期限切れの端末" },
          devs.inactive.map((dev) =>
            row(
              dev,
              [
                icon(dev.kind === "viewer" ? "browser" : "phone"),
                h("span", { class: "anywhere" }, dev.kind === "viewer" ? "ブラウザ" : dev.name),
                h("span", { class: "pill off" }, dev.why === "revoked" ? "取り消し済み" : "期限切れ"),
              ],
              [["登録", timeTip(ymd(dev.createdAt), ymdhm(dev.createdAt), dev.createdAt)], ["最終アクセス", lastSeen(dev.lastSeenAt, now)]],
              null,
            ),
          ),
        )
      : h("div", { id: "inactive-list", hidden: true }),
  );
}

async function revoke(v: View, dev: AdminDevice): Promise<void> {
  const browser = dev.kind === "viewer";
  const ok = await confirmAction({
    title: browser ? "このブラウザの登録を取り消しますか" : `${dev.name} の登録を取り消しますか`,
    items: browser
      ? ["このブラウザでは記録を見られなくなります。", "元に戻せません。"]
      : ["この端末は同期できなくなります。", "この端末で登録したブラウザも使えなくなります。", "元に戻せません。使うには端末を登録し直します。"],
    action: "取り消す",
    busy: "取り消し中",
    danger: true,
    run: async () => void (await api.revokeDevice(dev.id)),
  });
  if (!ok) return;
  toast(browser ? "ブラウザの登録を取り消しました" : `${dev.name} の登録を取り消しました`);
  await reload(v);
}

async function rename(v: View, u: AdminUser): Promise<void> {
  const before = u.username;
  let after = "";
  const ok = await askValue({
    title: before ? `${before} のユーザー名を変更` : "ユーザー名を設定",
    label: "ユーザー名",
    hint: "英小文字・数字・_ の 3〜20 文字。大文字は小文字として扱います。",
    value: before ?? "",
    check: (x) => {
      const n = normalizeUsername(x);
      if (n === null) {
        const t = x.trim();
        if (t === "") return "ユーザー名を入力してください。";
        if (t.length < 3 || t.length > 20) return "3〜20 文字で入力してください。";
        return "使える文字は英字・数字・_ だけです。";
      }
      return n === before ? "今のユーザー名と同じです。" : null;
    },
    action: before ? "変更" : "設定",
    busy: before ? "変更中" : "設定中",
    run: async (x) => {
      after = normalizeUsername(x)!;
      await api.setUsername(u.id, after);
    },
  });
  if (!ok) return;
  toast(
    before ? `ユーザー名を ${after} に変更しました` : `ユーザー名を ${after} に設定しました`,
    before
      ? {
          label: "元に戻す",
          run: async () => {
            try {
              await api.setUsername(u.id, before);
              toast(`ユーザー名を ${before} に戻しました`);
            } catch {
              toast("元に戻せませんでした。詳細で変更してください。");
            }
            await reload(v);
          },
        }
      : undefined,
  );
  await reload(v);
}

/** Says that the quota changed (null: to the default), with 「元に戻す」, and reloads. */
async function quotaChanged(v: View, u: AdminUser, bytes: number | null): Promise<void> {
  const before = u.quotaBytes ?? null;
  const name = nameOf(u);
  toast(bytes === null ? `${name} の容量を既定値に戻しました` : `${name} の容量を ${fmtBytes(bytes)} に変更しました`, {
    label: "元に戻す",
    run: async () => {
      try {
        await api.setQuota(u.id, before);
        toast(`${name} の容量を元に戻しました`);
      } catch {
        toast("元に戻せませんでした。詳細で変更してください。");
      }
      await reload(v);
      // The toast and its button go away.
      document.getElementById("quota-btn")?.focus();
    },
  });
  await reload(v);
}

async function changeQuota(v: View, d: Data, u: AdminUser): Promise<void> {
  const std = limitOf(d.settings, "USER_QUOTA_BYTES");
  const now = quotaOf(u, d.settings);
  const value = now === null ? "" : gibText(now);
  let after = 0;
  const ok = await askValue({
    title: `${nameOf(u)} の容量を変更`,
    label: "容量（GiB）",
    hint: `${std === null ? "" : `既定値は ${fmtBytes(std)} です。`}使用量より小さくすると、新しい記録を保存できなくなります。保存済みの記録は消えません。`,
    value,
    check: (x) => {
      if (x.trim() === "") return "容量を入力してください。";
      const n = parseGib(x);
      if (n === null) return "0 より大きい数を、小数 3 桁までで入力してください。";
      return u.quotaBytes != null && n === parseGib(value) ? "今の容量と同じです。" : null;
    },
    action: "変更",
    busy: "変更中",
    run: async (x) => {
      after = parseGib(x)!;
      await api.setQuota(u.id, after);
    },
  });
  if (ok) await quotaChanged(v, u, after);
}

async function stop(v: View, u: AdminUser): Promise<void> {
  const name = nameOf(u);
  const ok = await confirmAction({
    title: `${name} を停止しますか`,
    items: ["すべての端末で同期とブラウザでの閲覧ができなくなります。", "共有チェックインはフォロワーに表示されなくなります。", "データは消えません。再開できます。"],
    action: "停止",
    busy: "停止中",
    danger: true,
    run: async () => void (await api.disable(u.id)),
  });
  if (!ok) return;
  toast(`${name} を停止しました`, {
    label: "元に戻す",
    run: async () => {
      try {
        await api.enable(u.id);
        toast(`${name} を再開しました`);
      } catch {
        toast("再開できませんでした。詳細で再開してください。");
      }
      await reload(v);
    },
  });
  await reload(v);
}

async function resume(v: View, u: AdminUser): Promise<void> {
  const name = nameOf(u);
  await api.enable(u.id);
  toast(`${name} を再開しました`, {
    label: "元に戻す",
    run: async () => {
      try {
        await api.disable(u.id);
        toast(`${name} を停止しました`);
      } catch {
        toast("停止できませんでした。詳細で停止してください。");
      }
      await reload(v);
    },
  });
  await reload(v);
}

// ---- 招待 ----

const INVITE_STATUS: Record<Invite["status"], [string, string]> = {
  pending: ["未使用", "pri"],
  used: ["使用済み", "ok"],
  expired: ["期限切れ", "off"],
  revoked: ["取り消し済み", "off"],
};

function invites(v: View, d: Data): HTMLElement {
  const now = d.at;
  const slot = h("div", { class: "adm-slot" });
  const days = h(
    "select",
    { class: "field", id: "invite-days" },
    [1, 7, 30].map((n) => h("option", { value: n, selected: ui.inviteDays === n }, `${n} 日`)),
  );
  days.addEventListener("change", () => (ui.inviteDays = Number(days.value)));
  const create = h("button", { class: "btn primary", type: "button", id: "invite-btn" }, "招待を作成");
  const doCreate = (btn: HTMLButtonElement, where: HTMLElement) =>
    void run(btn, "作成中", where, async () => {
      const r = await api.createInvite(ui.inviteDays);
      // The link is built here from the origin, as the server builds it.
      ui.invite = { id: r.id, code: r.code, expiresAt: r.expiresAt, link: inviteLink(location.origin, r.code) };
      await reload(v);
      document.getElementById("issued-h")?.focus();
    });
  create.addEventListener("click", () => doCreate(create, slot));

  const inv = ui.invite;
  const panel = inv
    ? codePanel(
        {
          title: "招待",
          code: inv.code,
          link: inv.link,
          expiresAt: inv.expiresAt,
          qrLabel: "招待の QR コード",
          onClose: () => {
            ui.invite = null;
            v.render();
            document.getElementById("invite-btn")?.focus();
          },
        },
        Date.now(),
      )
    : null;
  panel?.querySelector("h3")?.setAttribute("id", "issued-h");
  panel?.querySelector("h3")?.setAttribute("tabindex", "-1");

  const pending = d.invites.filter((i) => i.status === "pending");
  const shown = ui.inviteFilter === "pending" ? pending : d.invites;
  const seg = h(
    "div",
    { class: "seg", role: "group", "aria-label": "表示する招待" },
    (
      [
        ["pending", `未使用 ${pending.length}`],
        ["all", `すべて ${d.invites.length}`],
      ] as const
    ).map(([k, label]) => {
      const b = h("button", { type: "button", id: `inv-f-${k}`, "aria-pressed": ui.inviteFilter === k ? "true" : "false" }, label);
      b.addEventListener("click", () => {
        ui.inviteFilter = k;
        v.render();
      });
      return b;
    }),
  );

  const mode = d.settings.registration.mode === "open" ? "誰でも可能" : "招待制";
  return h(
    "div",
    { class: "adm-page" },
    linkC(v, { section: "users" }, "btn ghost sm adm-back", icon("back"), "ユーザー"),
    h1("ユーザーを招待", h("span", { class: "chip" }, `新規登録: ${mode}`)),
    h(
      "section",
      { class: "card adm-pad", "aria-label": "招待の作成" },
      h("div", { class: "adm-acts adm-end" }, h("label", { class: "adm-field" }, h("span", null, "有効期限"), days), create),
      slot,
      panel,
    ),
    h(
      "section",
      { class: "card", "aria-labelledby": "inv-h" },
      h("div", { class: "cardhead adm-wrap" }, h("h2", { id: "inv-h" }, "招待の一覧"), h("span", { class: "grow" }), seg),
      h(
        "ul",
        { class: "adm-list adm-invites" },
        h("li", { class: "adm-lhead", "aria-hidden": "true" }, h("span", null, "状態"), h("span", null, "作成"), h("span", null, "有効期限"), h("span", null, "ユーザー"), h("span")),
        shown.length === 0 ? h("li", { class: "adm-none" }, ui.inviteFilter === "pending" ? "未使用の招待はありません。" : "招待はありません。") : null,
        shown.map((i) => {
          const [label, cls] = INVITE_STATUS[i.status];
          let action: HTMLElement | null = null;
          if (i.status === "pending") {
            const b = h("button", { class: "btn danger sm", type: "button", id: `inv-rv-${i.id}` }, "取り消す");
            b.addEventListener("click", () => void revokeInvite(v, i));
            action = b;
          }
          const left = remaining(i.expiresAt, now);
          return h(
            "li",
            { class: "adm-drow" },
            h("span", { class: "adm-c" }, h("span", { class: `pill ${cls}` }, label)),
            h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, "作成"), exact(i.createdAt, now)),
            h(
              "span",
              { class: "adm-c" },
              h("span", { class: "adm-k" }, "有効期限"),
              i.status === "pending" && left ? h("span", { class: "num" }, `残り ${left}`) : h("span", { class: "muted num" }, ymd(i.expiresAt)),
            ),
            h(
              "span",
              { class: "adm-c" },
              h("span", { class: "adm-k" }, "ユーザー"),
              i.user ? link(v, { section: "users", user: i.user.id }, i.user.username ?? "未設定") : h("span", { class: "muted" }, "なし"),
            ),
            h("span", { class: "adm-c adm-act" }, action),
          );
        }),
      ),
    ),
  );
}

async function revokeInvite(v: View, i: Invite): Promise<void> {
  const ok = await confirmAction({
    title: "この招待を取り消しますか",
    items: ["登録リンクと QR コードは使えなくなります。", "元に戻せません。"],
    action: "取り消す",
    busy: "取り消し中",
    danger: true,
    run: async () => void (await api.revokeInvite(i.id)),
  });
  if (!ok) return;
  if (ui.invite?.id === i.id) ui.invite = null;
  toast("招待を取り消しました");
  await reload(v);
}

// ---- 共有チェックイン ----

function checkins(v: View, d: Data): HTMLElement {
  const owners = new Map<string, string>();
  for (const c of d.checkins) owners.set(c.user.id, c.user.username ?? "未設定");
  if (ui.checkinUser && !owners.has(ui.checkinUser)) ui.checkinUser = "";
  const sel = h(
    "select",
    { class: "field", id: "ci-user" },
    h("option", { value: "" }, "すべて"),
    [...owners].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => h("option", { value: id, selected: ui.checkinUser === id }, name)),
  );
  sel.addEventListener("change", () => {
    ui.checkinUser = sel.value;
    v.render();
  });
  const shown = ui.checkinUser ? d.checkins.filter((c) => c.user.id === ui.checkinUser) : d.checkins;
  return h(
    "div",
    { class: "adm-page" },
    h1("共有チェックイン"),
    h("p", { class: "muted adm-lead" }, "フォロワーに共有されたものだけを表示します。"),
    h("div", { class: "adm-tools" }, h("label", { class: "adm-field" }, h("span", null, "ユーザー"), sel), h("p", { class: "adm-count", role: "status" }, `${fmtCount(shown.length)} 件`)),
    h("section", { class: "card", "aria-label": "共有チェックインの一覧" }, checkinList(v, d, shown, true)),
  );
}

function checkinList(v: View, d: Data, list: SharedCheckin[], withUser: boolean): HTMLElement {
  const now = d.at;
  return h(
    "ul",
    { class: `adm-list adm-cis${withUser ? " with-user" : ""}` },
    h(
      "li",
      { class: "adm-lhead", "aria-hidden": "true" },
      h("span", null, "場所"),
      h("span", null, "コメント"),
      withUser ? h("span", null, "ユーザー") : null,
      h("span", null, "日時"),
      h("span"),
    ),
    list.length === 0 ? h("li", { class: "adm-none" }, "共有チェックインはありません。") : null,
    list.map((c) => {
      const del = h("button", { class: "btn danger sm", type: "button", id: `ci-del-${c.id}` }, "削除");
      del.addEventListener("click", () => void deleteCheckin(v, c));
      return h(
        "li",
        { class: "adm-drow" },
        h(
          "span",
          { class: "adm-c adm-name" },
          h("b", { class: "anywhere" }, c.venue ?? "名前なし"),
          c.category ? h("span", { class: "pill pri" }, c.category) : null,
          c.place ? h("small", { class: "muted anywhere" }, c.place) : null,
        ),
        h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, "コメント"), c.comment ? h("span", { class: "anywhere" }, c.comment) : h("span", { class: "muted" }, "なし")),
        withUser
          ? h(
              "span",
              { class: "adm-c" },
              h("span", { class: "adm-k" }, "ユーザー"),
              link(v, { section: "users", user: c.user.id }, c.user.username ?? "未設定"),
              c.userStatus === "active" ? null : h("span", { class: "pill bad" }, "停止中"),
            )
          : null,
        h("span", { class: "adm-c" }, h("span", { class: "adm-k" }, "日時"), c.t === null ? h("span", { class: "muted" }, "なし") : exact(c.t, now)),
        h("span", { class: "adm-c adm-act" }, del),
      );
    }),
  );
}

async function deleteCheckin(v: View, c: SharedCheckin): Promise<void> {
  const ok = await confirmAction({
    title: `「${c.venue ?? "名前なし"}」を削除しますか`,
    items: ["フォロワーの一覧から消えます。", "元に戻せません。"],
    action: "削除",
    busy: "削除中",
    danger: true,
    run: async () => void (await api.deleteCheckin(c.id)),
  });
  if (!ok) return;
  toast("共有チェックインを削除しました");
  await reload(v);
}

// ---- サーバの設定 ----

type Pill = [string, "ok" | "off" | "pri" | "warn" | "bad"];

function srow(label: string, name: string | null, value: Node | string, pill: Pill, effect?: string): HTMLElement {
  return h(
    "li",
    { class: "adm-srow" },
    h("span", { class: "adm-c adm-name" }, h("b", null, label), name ? h("small", { class: "mono muted anywhere" }, name) : null),
    h("span", { class: "adm-c num" }, value),
    h("span", { class: "adm-c" }, h("span", { class: `pill ${pill[1]}` }, pill[0])),
    effect ? h("p", { class: `adm-effect ${pill[1]}` }, icon(pill[1] === "bad" || pill[1] === "warn" ? "alert" : "info"), effect) : null,
  );
}

function settings(s: Settings): HTMLElement {
  const card = (title: string, id: string, rows: HTMLElement[]) =>
    h("section", { class: "card", "aria-labelledby": id }, h("div", { class: "cardhead" }, h("h2", { id }, title)), h("ul", { class: "adm-list adm-settings" }, rows));
  const limitValue = (name: string, n: number | null) => (n === null ? "—" : isBytes(name) ? fmtBytes(n) : fmtCount(n));
  const open = s.registration.mode === "open";
  const maxUsers = limitOf(s, "MAX_USERS");
  const maxTotal = limitOf(s, "MAX_TOTAL_BYTES");
  const anyInvalid = s.limits.some((l) => l.state === "invalid");
  return h(
    "div",
    { class: "adm-page" },
    h1("サーバの設定"),
    card("登録", "set-reg", [
      srow(
        "新規登録",
        "REGISTRATION",
        open ? "誰でも可能" : "招待制",
        s.registration.valid ? ["正常", "ok"] : ["不正", "bad"],
        s.registration.valid ? undefined : "値が不正なため、招待制として動作しています。",
      ),
    ]),
    card(
      "上限",
      "set-lim",
      // MAX_USERS only stops registrations without an invite, so it says nothing while an invite is needed.
      s.limits.filter((l) => l.name !== "MAX_USERS" || open || l.state === "invalid").map((l) =>
        srow(
          LIMIT_LABELS[l.name],
          l.name,
          limitValue(l.name, l.value),
          l.state === "invalid" ? ["不正", "bad"] : l.state === "default" ? ["既定値", "off"] : ["設定値", "pri"],
          l.state === "invalid"
            ? "ユーザー・端末・データの新規作成を停止しています。"
            : l.name === "MAX_USERS"
              ? "上限に達すると、登録には招待が必要になります。"
              : undefined,
        ),
      ),
    ),
    card("利用状況", "set-use", [
      srow(
        "ユーザー",
        null,
        `${fmtCount(s.usage.userCount)} 人${open && maxUsers !== null ? ` / ${fmtCount(maxUsers)} 人` : ""}`,
        open && maxUsers !== null && s.usage.userCount >= maxUsers ? ["上限", "warn"] : ["正常", "ok"],
      ),
      srow(
        "保存量",
        null,
        usage(s.usage.totalBytes, anyInvalid ? null : maxTotal),
        (() => {
          const p = percent(s.usage.totalBytes, maxTotal);
          return p !== null && p >= 100 ? (["上限", "bad"] as Pill) : p !== null && p >= WARN_PERCENT ? (["80% 以上", "warn"] as Pill) : (["正常", "ok"] as Pill);
        })(),
      ),
    ]),
    card(
      "回数制限",
      "set-rl",
      s.rateLimits.map((r) => {
        // Self-registration does not start without its limiter (ratelimit.ts).
        const stops = r.name === "RL_ACCOUNT" && open && !r.bound;
        return srow(
          RL_LABELS[r.name] ?? r.name,
          r.name,
          r.bound ? "あり" : "なし",
          r.bound ? ["正常", "ok"] : stops ? ["未設定", "bad"] : ["未設定", "warn"],
          stops ? "招待なしでは登録できません。" : undefined,
        );
      }),
    ),
    card("アプリとの連携", "set-app", [
      srow(
        "登録リンクをアプリで開く",
        "ANDROID_CERT_SHA256",
        s.appLinks.state === "set" ? `証明書 ${s.appLinks.count} 件` : "なし",
        s.appLinks.state === "set" ? ["正常", "ok"] : s.appLinks.state === "unset" ? ["未設定", "off"] : ["不正", "bad"],
        s.appLinks.state === "invalid" ? "値が不正なため、登録リンクはブラウザで開きます。" : undefined,
      ),
    ]),
    card("管理者", "set-admin", [
      srow(
        "サインイン",
        null,
        h("span", { class: "anywhere" }, s.admin.email),
        s.admin.via === "access" ? ["Cloudflare Access", "ok"] : ["開発用", "warn"],
      ),
      srow("Cloudflare Access", "CF_ACCESS_TEAM_DOMAIN, CF_ACCESS_AUD", s.access.configured ? "あり" : "なし", s.access.configured ? ["正常", "ok"] : ["未設定", "bad"]),
      s.devAdmin
        ? srow("開発用の管理トークン", "ALLOW_DEV_ADMIN", "有効", ["開発用", "warn"], "本番のサーバでは無効にしてください。")
        : srow("開発用の管理トークン", "ALLOW_DEV_ADMIN", "無効", ["正常", "ok"]),
    ]),
  );
}

const RL_LABELS: Record<string, string> = {
  RL_REGISTER: "端末の登録",
  RL_ACCOUNT: "招待なしの新規登録",
  RL_PAIRING: "ペアリングコードの発行",
  RL_LOOKUP: "ユーザー名の検索",
};
