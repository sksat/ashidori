// The calendar the date in the timeline's header opens: a month of days,
// Monday first, in a modal dialog. Days with a record have a dot, days after
// today cannot be chosen. Arrow keys move by a day or a week, PageUp and
// PageDown by a month, Home and End to the ends of the week (the APG date
// picker); Esc closes.

import { addDays } from "../data/timeline";
import { h, icon, replace } from "./dom";
import { mdLabel, todayKey, ymLabel } from "./format";
import { monthGrid, stepMonth } from "./period";

const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];

export interface CalendarOptions {
  /** The day shown when it opens. */
  value: string;
  /** Whether a day has a record (a dot). */
  has(date: string): boolean;
  onPick(date: string): void;
}

export function openCalendar(opts: CalendarOptions): void {
  const today = todayKey();
  const prev = document.activeElement as HTMLElement | null;
  let month = opts.value.slice(0, 7);
  let focus = opts.value > today ? today : opts.value;

  const title = h("h2", { id: "cal-t", "aria-live": "polite" });
  const grid = h("table", { class: "calgrid", role: "grid", "aria-labelledby": "cal-t" });
  const nav = (d: number, label: string, ic: string) =>
    h(
      "button",
      {
        class: "iconbtn",
        type: "button",
        "aria-label": label,
        onclick: () => {
          month = stepMonth(month, d);
          focus = clampTo(month, focus);
          draw(false);
        },
      },
      icon(ic),
    );
  const prevBtn = nav(-1, "前の月", "chevL");
  const nextBtn = nav(1, "次の月", "chevR");
  const close = (picked: string | null) => {
    dlg.close();
    dlg.remove();
    if (picked) opts.onPick(picked);
    else prev?.focus();
  };
  const dlg = h(
    "dialog",
    { class: "caldlg", "aria-labelledby": "cal-t" },
    h(
      "div",
      { class: "cal" },
      h("div", { class: "calhead" }, prevBtn, title, nextBtn),
      grid,
      h(
        "div",
        { class: "acts" },
        h("button", { class: "btn ghost", type: "button", onclick: () => close(today) }, "今日"),
        h("button", { class: "btn ghost", type: "button", onclick: () => close(null) }, "閉じる"),
      ),
    ),
  );
  dlg.addEventListener("cancel", (e) => {
    e.preventDefault();
    close(null);
  });
  dlg.addEventListener("click", (e) => {
    // A click on the backdrop (outside the box) closes.
    if (e.target === dlg) close(null);
  });

  /** The same day of the month in another month, kept within it and before today. */
  function clampTo(ym: string, d: string): string {
    const day = Math.min(Number(d.slice(8)), Number(addDays(`${stepMonth(ym, 1)}-01`, -1).slice(8)));
    const x = `${ym}-${String(day).padStart(2, "0")}`;
    return x > today ? today : x;
  }

  function draw(moveFocus: boolean): void {
    title.textContent = ymLabel(month);
    nextBtn.disabled = stepMonth(month, 1) > today.slice(0, 7);
    const head = h("tr", null, WEEKDAYS.map((w) => h("th", { scope: "col", abbr: `${w}曜日` }, w)));
    const rows = monthGrid(month).map((week) =>
      h(
        "tr",
        null,
        week.map((d) => {
          if (!d) return h("td", null);
          const future = d > today;
          const has = !future && opts.has(d);
          const b = h(
            "button",
            {
              type: "button",
              class: `calday${has ? " has" : ""}${d === today ? " today" : ""}`,
              tabindex: d === focus ? 0 : -1,
              disabled: future,
              "aria-current": d === opts.value ? "date" : null,
              "aria-label": `${mdLabel(d)}${has ? "、記録あり" : ""}${d === today ? "、今日" : ""}`,
              "data-d": d,
              onclick: () => close(d),
            },
            String(Number(d.slice(8))),
            has ? h("i", { "aria-hidden": "true" }) : null,
          );
          return h("td", null, b);
        }),
      ),
    );
    replace(grid, h("thead", null, head), h("tbody", null, rows));
    if (moveFocus) grid.querySelector<HTMLElement>(`[data-d="${focus}"]`)?.focus();
  }

  grid.addEventListener("keydown", (e) => {
    const t = (e.target as HTMLElement).dataset.d;
    if (!t) return;
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    let next: string | null = null;
    const dow = (new Date(`${t}T00:00:00`).getDay() + 6) % 7;
    if (e.key in step) next = addDays(t, step[e.key]!);
    else if (e.key === "Home") next = addDays(t, -dow);
    else if (e.key === "End") next = addDays(t, 6 - dow);
    else if (e.key === "PageUp" || e.key === "PageDown") next = clampTo(stepMonth(t.slice(0, 7), e.key === "PageUp" ? -1 : 1), t);
    else return;
    e.preventDefault();
    if (next > today) next = today;
    focus = next;
    month = next.slice(0, 7);
    draw(true);
  });

  document.body.appendChild(dlg);
  draw(false);
  dlg.showModal();
  grid.querySelector<HTMLElement>(`[data-d="${focus}"]`)?.focus();
}
