// タイムライン: one day, week or month of one device, as a list beside a
// large map (docs/web-ui.md, "タイムライン"). On a wide screen the list is
// on the left; on a phone the map fills the screen and the list is a bottom
// sheet with three heights, as the app's map tab.
//
// - The header: 「‹ 昨日 10月5日 (月) ▾ ›」 (the date opens a calendar) and
//   日・週・月, then the totals.
// - A day: its stays and trips. Choosing a row fits the map to it and dims
//   the rest; hovering or focusing a row draws its part of the map wider,
//   and the other way round. Stays have their names on the map.
// - A week or month: the totals, the modes, and the days, each opening it.
// - Today's route arrives after the day; the list says so in one line, with
//   the time of the last fix, and says when the newest record is older.

import { mainMode, modeInfo, placeName, PLACE_KIND_LABEL, type Segment, type Trip, type Unrecorded, type Visit } from "../data/model";
import type { DayData } from "../data/store";
import { addDays, checkInsOf, modeTotals } from "../data/timeline";
import { boundsOf, contentOf, EMPTY, groupOf, inGroup, type MapContent, type MapFix } from "../map/content";
import { openCalendar } from "./calendar";
import type { Ctx, Unit } from "./context";
import { announce, emoji, h, icon, replace, srOnly } from "./dom";
import { fmtDist, fmtDur, fmtKm, hm, mdLabel, nf, todayKey, whenText } from "./format";
import { MapPanel } from "./mappanel";
import { inPeriod, nearestDays, periodEnd, periodKey, periodLabel, periodStart, stepPeriod, unitOf } from "./period";
import { Sheet, type SheetState } from "./sheet";

const PAGE = 7;
const UNIT_NAME: Record<Unit, string> = { day: "日", week: "週", month: "月" };

let panel: MapPanel | null = null;
let sheet: Sheet | null = null;
/** What the list shows, to rebuild it only when that changes (not on every progress event). */
let listSig = "";
/** What the map shows, to fit it only when the period changes. */
let mapSig = "";

// ------------------------------------------------------------- data

/** The days of the shown device in a period, oldest first. */
export function daysOf(ctx: Ctx, key: string): DayData[] {
  const st = ctx.store;
  const dev = ctx.state.device;
  if (!st || !dev) return [];
  return st
    .days(dev)
    .filter((d) => inPeriod(key, d))
    .sort()
    .map((d) => st.day(dev, d))
    .filter((d): d is DayData => d !== null);
}

export interface PeriodStats {
  distanceM: number;
  steps: number;
  places: number;
  stays: number;
  days: number;
  modes: [string, number][];
}

export function statsOf(days: DayData[]): PeriodStats {
  const places = new Set<string>();
  let stays = 0;
  for (const d of days)
    for (const s of d.segments)
      if (s.type === "visit") {
        stays++;
        places.add(s.placeKey ?? `${s.lat.toFixed(3)},${s.lon.toFixed(3)}`);
      }
  const modes = modeTotals(days.map((d) => d.summary));
  return {
    distanceM: modes.reduce((a, [, v]) => a + v, 0),
    steps: days.reduce((a, d) => a + d.summary.steps, 0),
    places: places.size,
    stays,
    days: days.filter((d) => d.summary.visits > 0 || d.summary.totalDistanceM > 0).length,
    modes,
  };
}

/** The last fix of the selected device. */
function lastFix(ctx: Ctx): { t: number; fix: MapFix } | null {
  const dev = ctx.state.device;
  const s = dev ? ctx.store?.status.get(dev)?.status : null;
  if (!s?.lastFix) return null;
  return { t: s.lastFix.t, fix: { lon: s.lastFix.lon, lat: s.lastFix.lat, acc: s.lastFix.acc, color: null } };
}

/** Whether the days of the period are all opened (or nothing older is left). */
function covered(ctx: Ctx, key: string): boolean {
  const store = ctx.store;
  const dev = ctx.state.device;
  if (!store || !dev || !store.hasMore(dev)) return true;
  const days = store.days(dev);
  return days.length > 0 && days[days.length - 1]! < periodStart(key);
}

function placeOf(ctx: Ctx, v: Visit) {
  return v.placeKey ? ctx.store?.places.find((p) => p.key === v.placeKey) : undefined;
}

// --------------------------------------------------------- loading

let queue: Promise<void> = Promise.resolve();

/** Opens `n` more days of the shown device (one load at a time). */
export function ensureDays(ctx: Ctx, n: number): Promise<void> {
  // The store and the device of the request: not those shown when its turn comes.
  const store = ctx.store;
  const dev = ctx.state.device;
  const run = async () => {
    if (!store || !dev || ctx.store !== store || ctx.state.device !== dev) return;
    try {
      await store.loadMore(dev, n);
    } catch {
      // An unauthorized token is handled by the store's event; other failures are counted.
    }
  };
  queue = queue.then(run, run);
  return queue;
}

/** Opens days until the period is covered; stops when another period, device or registration is shown. */
async function ensurePeriod(ctx: Ctx, key: string): Promise<void> {
  const store = ctx.store;
  const dev = ctx.state.device;
  for (let i = 0; i < 500; i++) {
    if (ctx.state.key !== key || ctx.store !== store || ctx.state.device !== dev || covered(ctx, key)) return;
    await ensureDays(ctx, PAGE);
  }
}

/** Shows the period, and opens its days if needed. */
function show(ctx: Ctx, key: string, focus: string | null = null): void {
  ctx.state.key = key;
  ctx.state.unit = unitOf(key);
  ctx.state.sel = null;
  refreshTimeline(ctx);
  if (focus) {
    const el = document.querySelector<HTMLElement>(focus);
    // A button that became disabled (the newest day) hands the focus to the date.
    (el && !(el as HTMLButtonElement).disabled ? el : document.getElementById("datebtn"))?.focus();
  }
  const l = periodLabel(key);
  announce(`${l.rel ? `${l.rel} ` : ""}${l.text}`);
  void ensurePeriod(ctx, key).then(() => ctx.state.key === key && refreshTimeline(ctx));
}

// ---------------------------------------------------------------- rows

function visitRow(ctx: Ctx, d: DayData, v: Visit, i: number): HTMLElement {
  const place = placeOf(ctx, v);
  const cap = `${hm(v.start)} – ${hm(v.end)}・${fmtDur(v.end - v.start)}` + (v.radius > 80 ? `・範囲 約${Math.round(v.radius / 10) * 10}m` : "");
  const chips: HTMLElement[] = [];
  if (place && place.kind !== "UNKNOWN" && placeName(place) !== PLACE_KIND_LABEL[place.kind]) chips.push(h("span", { class: "cichip" }, PLACE_KIND_LABEL[place.kind]));
  for (const c of checkInsOf(v, d.checkIns)) chips.push(h("span", { class: "cichip" }, `✓ ${c.venue}`));
  return row(ctx, d, i, "v", null, h("span", { class: "pn" }, placeName(place)), h("span", { class: "cap num" }, cap), chips.length ? h("span", { class: "chips" }, chips) : null);
}

function tripRow(ctx: Ctx, d: DayData, t: Trip, i: number): HTMLElement {
  const legs = t.legs.filter((l) => l.mode !== "STILL").reverse();
  return row(
    ctx,
    d,
    i,
    "t",
    modeInfo(mainMode(t)).color,
    h("span", { class: "cap num" }, `${hm(t.start)} – ${hm(t.end)}・${fmtDur(t.end - t.start)}`),
    legs.map((l) => {
      const m = modeInfo(l.mode);
      return h(
        "span",
        { class: "leg" },
        h("span", { class: "lm" }, emoji(m.emoji), ` ${m.label}${l.confidence < 0.5 ? "（推定）" : ""}`, l.corrected ? h("span", { class: "edited", "aria-label": "編集済み" }, "✎") : null),
        h("span", { class: "ld num" }, `${l.uncertain >= 0.3 ? "約" : ""}${fmtDist(l.distanceM)}・${fmtDur(l.end - l.start)}${l.steps > 0 ? `・${nf(l.steps)}歩` : ""}`),
      );
    }),
  );
}

/** 記録なし: how the user got from one place to the next is unknown. */
function unrecordedRow(ctx: Ctx, d: DayData, u: Unrecorded, i: number): HTMLElement {
  return row(ctx, d, i, "u", null, h("span", { class: "pn" }, "記録なし"), h("span", { class: "cap num" }, `${hm(u.start)} – ${hm(u.end)}・${fmtDur(u.end - u.start)}`));
}

function row(ctx: Ctx, d: DayData, i: number, kind: string, color: string | null, ...body: (HTMLElement | HTMLElement[] | null)[]): HTMLElement {
  const g = groupOf(d.date, i);
  return h(
    "li",
    { class: `row ${kind}`, "data-g": g, css: color ? { "--c": color } : undefined },
    h("span", { class: "rail", "aria-hidden": "true" }, kind === "v" ? h("i") : null),
    h("button", { class: "rowbtn", type: "button", "aria-pressed": String(ctx.state.sel === i), "data-i": String(i), onclick: () => select(ctx, i, false) }, ...body),
  );
}

/** The segments shown as rows, newest first (as on main; see docs/web-ui.md), with their index in the day. */
function shown(d: DayData): [Segment, number][] {
  return d.segments
    .map((s, i): [Segment, number] => [s, i])
    .reverse()
    .filter(([s]) => s.type !== "trip" || s.legs.some((l) => l.mode !== "STILL"));
}

function dayRows(ctx: Ctx, d: DayData): HTMLElement {
  return h(
    "ol",
    { class: "rows", "aria-label": `${mdLabel(d.date)}の滞在と移動` },
    shown(d).map(([s, i]) => (s.type === "visit" ? visitRow(ctx, d, s, i) : s.type === "unrecorded" ? unrecordedRow(ctx, d, s, i) : tripRow(ctx, d, s, i))),
  );
}

/** A day of a week or month: its date and totals; opens the day. */
function periodDayRow(ctx: Ctx, d: DayData): HTMLElement {
  const l = periodLabel(d.date);
  return h(
    "li",
    { "data-g": d.date },
    h(
      "button",
      { class: "dayrow", type: "button", onclick: () => show(ctx, d.date, "#datebtn") },
      h("span", { class: "dt" }, l.rel ? h("span", { class: "rel" }, l.rel) : null, l.text),
      h("span", { class: "ds num" }, `${fmtKm(d.summary.totalDistanceM)}・${nf(d.summary.steps)}歩`),
      h("span", { class: "chev", "aria-hidden": "true" }, icon("chevR")),
    ),
  );
}

export function modeBar(modes: [string, number][]): HTMLElement[] {
  return [
    h(
      "div",
      { class: "modebar", "aria-hidden": "true" },
      modes.map(([m, km]) => h("i", { css: { "flex-grow": String(km), "--c": modeInfo(m as never).color } })),
    ),
    h(
      "ul",
      { class: "modelist" },
      modes.map(([m, d]) => {
        const info = modeInfo(m as never);
        return h("li", null, emoji(info.emoji), srOnly(info.label), " ", h("span", { class: "num" }, fmtKm(d)));
      }),
    ),
  ];
}

// ------------------------------------------------------------ notices

/**
 * One line at the top of the list when the period reaches the newest
 * record: why today's route is not shown, with the time of the last fix;
 * or, when the record stops before today, since when there is none.
 */
function freshness(ctx: Ctx, key: string): HTMLElement | null {
  const store = ctx.store;
  const dev = ctx.state.device;
  if (!store || !dev) return null;
  const today = todayKey();
  const newest = store.days(dev)[0];
  const reaches = inPeriod(key, today) || (newest !== undefined && periodEnd(key) >= newest);
  if (!reaches) return null;
  const fix = lastFix(ctx);
  if (fix && todayKey(fix.t) === today)
    return h("p", { class: "notice today" }, h("i", { "aria-hidden": "true" }), h("span", null, "今日の経路は翌日に表示します"), h("span", { class: "muted num" }, `最終測位 ${hm(fix.t)}`));
  if (fix) return h("p", { class: "notice old" }, icon("info"), h("span", null, `${whenText(fix.t)} 以降の記録はありません`));
  if (newest && newest < addDays(today, -1)) return h("p", { class: "notice old" }, icon("info"), h("span", null, `${mdLabel(newest)} より後の記録はありません`));
  return null;
}

/** A day or period without a record: the nearest recorded days around it. */
function emptyPeriod(ctx: Ctx, key: string): HTMLElement {
  const store = ctx.store;
  const dev = ctx.state.device;
  const days = store && dev ? store.days(dev) : [];
  const { before, after } = nearestDays(days, periodStart(key));
  const later = nearestDays(days, periodEnd(key)).after;
  const unit = unitOf(key);
  const go = (d: string, label: string) => h("button", { class: "btn ghost", type: "button", onclick: () => show(ctx, periodKey(unit, d), "#datebtn") }, label);
  return h(
    "div",
    { class: "empty" },
    icon("history"),
    h("b", null, unit === "day" ? "この日の記録はありません" : `この${UNIT_NAME[unit]}の記録はありません`),
    h(
      "div",
      { class: "acts" },
      before ? go(before, unit === "day" ? `前の記録（${mdLabel(before)}）` : "前の記録") : null,
      (unit === "day" ? after : later) ? go((unit === "day" ? after : later)!, unit === "day" ? `次の記録（${mdLabel(after!)}）` : "次の記録") : null,
    ),
  );
}

function loadingLine(ctx: Ctx): HTMLElement {
  const p = ctx.store?.progress;
  return h("div", { role: "status", class: "bar info", id: "tl-progress" }, h("span", { class: "spin" }), p ? `読み込み中 ${p.ready} / ${p.target} 日` : "読み込み中");
}

function skeleton(n: number): HTMLElement[] {
  return Array.from({ length: n }, () => h("div", { class: "skel sk-line row", "aria-hidden": "true" }));
}

// ---------------------------------------------------------------- view

export function renderTimeline(ctx: Ctx, main: HTMLElement): void {
  const st = ctx.state;
  const devices = ctx.store?.recordingDevices() ?? [];
  if (!st.device || !devices.includes(st.device)) st.device = devices[0] ?? null;

  const grab = h("button", { class: "grab", type: "button", "aria-controls": "tl-side" }, h("i", { "aria-hidden": "true" }));
  const head = h("div", { class: "vhead", id: "tl-head" });
  const list = h("div", { class: "vlist", id: "tl-list" });
  const side = h("section", { class: "vside", id: "tl-side", "aria-labelledby": "h1" }, grab, head, list);

  if (!panel) {
    panel = new MapPanel("経路の地図");
    panel.setEvents({ hover: (g) => markHover(g), pick: (g) => pick(ctx, g) });
  }
  const mapPane = h("div", { class: "vmap" }, panel.el);
  const viewer = h("div", { class: "viewer" }, side, mapPane);
  replace(main, h("h1", { class: "sr-only", id: "h1", tabindex: -1 }, "タイムライン"), viewer);
  main.classList.add("fill");

  sheet?.destroy();
  let was: SheetState | null = null;
  sheet = new Sheet(side, viewer, grab, head, [head], (cover, state) => {
    panel?.setInsets(cover);
    panel?.el.classList.toggle("covered", state === "full");
    // A selected row stays in sight when the sheet is raised or lowered.
    if (state !== was && was !== null && ctx.state.sel !== null) panel?.fit(true);
    was = state;
  });
  listSig = "";
  mapSig = "";
  refreshTimeline(ctx);
  sheet.layout();
  panel.resize();
  // Fit again now that the sheet covers part of the map (a phone).
  panel.fit();
}

/** Updates the header, the list and the map in place (store progress and changes, navigation). */
export function refreshTimeline(ctx: Ctx): void {
  const head = document.getElementById("tl-head");
  const list = document.getElementById("tl-list");
  if (!head || !list) return;
  const st = ctx.state;
  const store = ctx.store;
  const dev = st.device;
  const days = store && dev ? store.days(dev) : [];
  // The first view: the newest recorded day (or today without any).
  if (!st.key && st.load.kind === "ready" && (days.length || (store && dev && !store.hasMore(dev)) || !dev)) st.key = periodKey(st.unit, days[0] ?? todayKey());
  const key = st.key;
  fillHead(ctx, head, key);
  fillList(ctx, list, key);
  updateMap(ctx, key);
}

function fillHead(ctx: Ctx, head: HTMLElement, key: string): void {
  const st = ctx.state;
  const store = ctx.store;
  const dev = st.device;
  const active = document.activeElement?.id ?? null;
  const today = todayKey();
  const unit = st.unit;
  const prevKey = key ? stepPeriod(key, -1) : "";
  const nextKey = key ? stepPeriod(key, 1) : "";
  const oldest = store && dev ? store.days(dev).at(-1) : undefined;
  const canPrev = !!key && (!!(store && dev && store.hasMore(dev)) || (oldest !== undefined && oldest <= periodEnd(prevKey)));
  const canNext = !!key && periodStart(nextKey) <= today;
  const l = key ? periodLabel(key) : null;
  const dateBtn = h(
    "button",
    {
      class: "datebtn",
      id: "datebtn",
      type: "button",
      "aria-haspopup": "dialog",
      disabled: !key,
      onclick: () =>
        openCalendar({
          value: key ? periodStart(key) : today,
          has: (d) => !!(store && dev && store.days(dev).includes(d)),
          onPick: (d) => show(ctx, periodKey(st.unit, d), "#datebtn"),
        }),
    },
    h("span", { class: "dl" }, l ? [l.rel ? h("span", { class: "rel" }, l.rel) : null, l.text] : "読み込み中"),
    srOnly("（カレンダーを開く）"),
    icon("chevD"),
  );
  const nav = (d: -1 | 1, ok: boolean) =>
    h(
      "button",
      {
        class: "iconbtn",
        id: d < 0 ? "tl-prev" : "tl-next",
        type: "button",
        "aria-label": `${d < 0 ? "前" : "次"}の${UNIT_NAME[unit]}`,
        "data-tip": `${d < 0 ? "前" : "次"}の${UNIT_NAME[unit]}`,
        disabled: !ok,
        onclick: () => show(ctx, d < 0 ? prevKey : nextKey, d < 0 ? "#tl-prev" : "#tl-next"),
      },
      icon(d < 0 ? "chevL" : "chevR"),
    );
  const unitBtn = (u: Unit) =>
    h(
      "button",
      {
        type: "button",
        "aria-pressed": String(unit === u),
        onclick: () => {
          if (st.unit === u) return;
          // The same day in another unit: the selected day, or the newest of the period.
          const anchor = key ? (unitOf(key) === "day" ? key : (daysOf(ctx, key).at(-1)?.date ?? periodStart(key))) : today;
          st.unit = u;
          show(ctx, periodKey(u, anchor > today ? today : anchor), `#unit-${u}`);
        },
        id: `unit-${u}`,
      },
      UNIT_NAME[u],
    );
  const sum = h("p", { class: "vsum num" }, summaryText(ctx, key));
  replace(
    head,
    h("div", { class: "datebar" }, nav(-1, canPrev), dateBtn, nav(1, canNext)),
    h("div", { class: "seg units", role: "group", "aria-label": "単位" }, unitBtn("day"), unitBtn("week"), unitBtn("month")),
    sum,
  );
  if (active && head.querySelector(`#${active}`)) head.querySelector<HTMLElement>(`#${active}`)!.focus();
}

function summaryText(ctx: Ctx, key: string): string {
  if (!key) return "";
  const days = daysOf(ctx, key);
  if (!days.length) return "";
  const a = statsOf(days);
  if (unitOf(key) === "day") return `${fmtKm(a.distanceM)}・${nf(a.steps)}歩・滞在 ${a.stays}か所`;
  return `${fmtKm(a.distanceM)}・${nf(a.steps)}歩・${a.places}か所・記録日数 ${a.days}日`;
}

const ids = new WeakMap<object, number>();
let nextId = 0;
const idOf = (o: object) => ids.get(o) ?? (ids.set(o, ++nextId), nextId);

function fillList(ctx: Ctx, list: HTMLElement, key: string): void {
  const st = ctx.state;
  const store = ctx.store;
  const dev = st.device;
  if (st.load.kind === "error") {
    listSig = "error";
    replace(
      list,
      h(
        "div",
        { class: "errpanel", role: "alert" },
        icon("xcirc"),
        h("div", { class: "grow" }, h("b", null, st.load.message), " ", st.load.status ? h("small", null, `HTTP ${st.load.status}`) : null),
        h("button", { class: "btn ghost sm", type: "button", onclick: () => ctx.retry() }, "再試行"),
      ),
    );
    return;
  }
  const days = key ? daysOf(ctx, key) : [];
  const done = !!key && covered(ctx, key);
  const fix = lastFix(ctx);
  const sig = [key, dev, st.load.kind, done, days.map(idOf).join(","), store && dev ? `${store.days(dev)[0]}|${store.failures(dev)}` : "", fix?.t ?? ""].join("|");
  const progress = document.getElementById("tl-progress");
  if (sig === listSig) {
    // Only the progress changed: update the line in place (the list keeps its scroll).
    if (progress) replace(progress, ...loadingLine(ctx).childNodes);
    return;
  }
  const keepScroll = listSig.split("|")[0] === key ? list.scrollTop : 0;
  listSig = sig;

  if (st.load.kind === "loading" || !key) {
    replace(list, loadingLine(ctx), skeleton(4));
    return;
  }
  if (!dev) {
    replace(list, h("div", { class: "empty" }, icon("history"), h("b", null, "まだ記録がありません")));
    return;
  }
  const failures = store!.failures(dev);
  const items: (HTMLElement | null)[] = [freshness(ctx, key), failures ? h("p", { class: "partial" }, icon("alert"), `読めない記録が ${failures} 件あります`) : null];
  if (unitOf(key) === "day") {
    const d = days[0];
    if (d) items.push(d.partial ? h("p", { class: "partial" }, icon("alert"), "一部の記録が未受信") : null, dayRows(ctx, d));
    else if (done && key !== todayKey()) items.push(emptyPeriod(ctx, key));
    else if (!done) items.push(loadingLine(ctx));
  } else {
    if (days.length) {
      const a = statsOf(days);
      items.push(h("div", { class: "pmodes" }, modeBar(a.modes)));
      items.push(h("ol", { class: "daylist", "aria-label": "日ごとの記録" }, days.map((d) => periodDayRow(ctx, d))));
    }
    if (!done) items.push(loadingLine(ctx));
    else if (!days.length) items.push(emptyPeriod(ctx, key));
  }
  replace(list, ...items);
  list.scrollTop = keepScroll;
  for (const el of list.querySelectorAll<HTMLElement>("[data-g]")) {
    const g = el.dataset.g!;
    const on = () => panel?.setHover(g);
    const off = () => panel?.setHover(null);
    el.addEventListener("mouseenter", on);
    el.addEventListener("mouseleave", off);
    el.addEventListener("focusin", on);
    el.addEventListener("focusout", off);
  }
}

function contentFor(ctx: Ctx, key: string): MapContent {
  const days = daysOf(ctx, key);
  const fix = lastFix(ctx);
  const fixes = fix && inPeriod(key, todayKey()) && todayKey(fix.t) === todayKey() ? [fix.fix] : [];
  if (unitOf(key) !== "day") return contentOf(days, null, { fixes });
  const sel = ctx.state.sel;
  return contentOf(days, sel !== null ? { date: key, index: sel } : null, { fixes, nameOf: (v) => placeName(placeOf(ctx, v)) });
}

function updateMap(ctx: Ctx, key: string): void {
  if (!panel) return;
  const st = ctx.state;
  panel.setHead(...deviceSwitch(ctx));
  if (st.load.kind !== "ready" || !key) {
    panel.setContent(EMPTY);
    panel.setOverlay(...(st.load.kind === "loading" || !key ? [h("span", { class: "spin" }), "読み込み中"] : []));
    mapSig = "";
    return;
  }
  const content = contentFor(ctx, key);
  const sig = `${key}|${st.device}|${boundsOf(content)?.join(",") ?? ""}`;
  // Fit when what is shown changed; not when only the store's progress did.
  panel.setContent(content, sig !== mapSig);
  mapSig = sig;
  const empty = !content.routes.length && !content.stays.length && !content.fixes.length;
  panel.setOverlay(...(empty && covered(ctx, key) ? [unitOf(key) === "day" ? "この日の記録はありません" : "この期間の記録はありません"] : empty ? [h("span", { class: "spin" }), "読み込み中"] : []));
}

/** The device shown, at the top left of the map; a switch with more than one. */
function deviceSwitch(ctx: Ctx): HTMLElement[] {
  const store = ctx.store;
  const st = ctx.state;
  const devices = store?.recordingDevices() ?? [];
  if (!store || !st.device) return [];
  if (devices.length < 2) return [h("span", { class: "devchip" }, icon("phone"), store.deviceName(st.device))];
  return [
    h(
      "div",
      { class: "devswitch", role: "group", "aria-label": "端末" },
      devices.map((id) =>
        h(
          "button",
          {
            type: "button",
            "aria-pressed": String(id === st.device),
            onclick: () => {
              if (st.device === id) return;
              st.device = id;
              st.sel = null;
              if (st.key) show(ctx, st.key);
              else void ensureDays(ctx, PAGE).then(() => refreshTimeline(ctx));
            },
          },
          store.deviceName(id),
        ),
      ),
    ),
  ];
}

// ------------------------------------------------- selection and hover

/** Selects a row (again: the whole day), fits the map to it and dims the rest. */
function select(ctx: Ctx, index: number, fromMap: boolean): void {
  const st = ctx.state;
  if (!panel || !st.key || unitOf(st.key) !== "day") return;
  st.sel = st.sel === index && !fromMap ? null : index;
  const list = document.getElementById("tl-list");
  list?.querySelectorAll<HTMLButtonElement>(".rowbtn").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.i) === st.sel)));
  // On a phone, the list makes room for the map (the app's map tab).
  if (sheet && sheet.state !== "half") sheet.set("half" as SheetState);
  panel.setContent(contentFor(ctx, st.key), true, true);
  if (fromMap && st.sel !== null) {
    const b = list?.querySelector<HTMLElement>(`.rowbtn[data-i="${st.sel}"]`);
    b?.scrollIntoView({ block: "nearest" });
    b?.focus({ preventScroll: true });
  }
}

/** A row or day tapped on the map. */
function pick(ctx: Ctx, g: string): void {
  const key = ctx.state.key;
  if (!key) return;
  if (unitOf(key) === "day") {
    const i = Number(g.split("/")[1]);
    if (Number.isInteger(i)) select(ctx, i, true);
  } else show(ctx, g.split("/")[0]!, "#datebtn");
}

/** Marks the rows of what the pointer is over on the map. */
function markHover(g: string | null): void {
  panel?.setHover(g);
  document.querySelectorAll<HTMLElement>("#tl-list [data-g]").forEach((el) => el.classList.toggle("hov", g !== null && inGroup(g, el.dataset.g!)));
}

/**
 * Leaves the timeline. The map is kept for the way back, except when the
 * registration ended (`forget`): what it drew is decrypted data and goes
 * with the key.
 */
export function disposeTimeline(forget = false): void {
  sheet?.destroy();
  sheet = null;
  if (forget) {
    panel?.destroy();
    panel = null;
    listSig = "";
    mapSig = "";
  }
  document.getElementById("main")?.classList.remove("fill");
}
