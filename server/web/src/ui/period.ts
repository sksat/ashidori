// Days, weeks and months as the viewer shows them: a period is a key
// ("YYYY-MM-DD", "w:YYYY-MM-DD" with the Monday, or "m:YYYY-MM"), its first
// and last day, its label, the period before or after it, and the days of
// a month for the calendar. Pure: no DOM, no store.

import { addDays } from "../data/timeline";
import { md, mdLabel, todayKey, weekStart, ymLabel } from "./format";
import type { Unit } from "./context";

export function periodKey(unit: Unit, date: string): string {
  return unit === "day" ? date : unit === "week" ? `w:${weekStart(date)}` : `m:${date.slice(0, 7)}`;
}

export function unitOf(key: string): Unit {
  return key.startsWith("w:") ? "week" : key.startsWith("m:") ? "month" : "day";
}

/** The first day of the period. */
export function periodStart(key: string): string {
  if (key.startsWith("w:")) return key.slice(2);
  if (key.startsWith("m:")) return `${key.slice(2)}-01`;
  return key;
}

/** The last day of the period. */
export function periodEnd(key: string): string {
  if (key.startsWith("w:")) return addDays(key.slice(2), 6);
  if (key.startsWith("m:")) return addDays(`${monthAfter(key.slice(2), 1)}-01`, -1);
  return key;
}

function monthAfter(ym: string, n: number): string {
  const [y, m] = ym.split("-").map(Number);
  const t = new Date(Date.UTC(y!, m! - 1 + n, 1));
  return t.toISOString().slice(0, 7);
}

/** The period `n` steps before (negative) or after (positive). */
export function stepPeriod(key: string, n: number): string {
  if (key.startsWith("w:")) return `w:${addDays(key.slice(2), 7 * n)}`;
  if (key.startsWith("m:")) return `m:${monthAfter(key.slice(2), n)}`;
  return addDays(key, n);
}

export function inPeriod(key: string, date: string): boolean {
  return date >= periodStart(key) && date <= periodEnd(key);
}

/** 「今日」「昨日」「今週」「今月」 or "", and the date: 「10月5日 (月)」「10/5〜10/11」「2026年10月」. */
export function periodLabel(key: string, today = todayKey()): { rel: string; text: string } {
  if (key.startsWith("w:")) {
    const s = key.slice(2);
    return { rel: s === weekStart(today) ? "今週" : "", text: `${md(s)}〜${md(addDays(s, 6))}` };
  }
  if (key.startsWith("m:")) return { rel: key.slice(2) === today.slice(0, 7) ? "今月" : "", text: ymLabel(key.slice(2)) };
  return { rel: key === today ? "今日" : key === addDays(today, -1) ? "昨日" : "", text: mdLabel(key) };
}

/**
 * The weeks of a month for a calendar, Monday first: 7 days each, with the
 * days of the months before and after as null.
 */
export function monthGrid(ym: string): (string | null)[][] {
  const first = `${ym}-01`;
  const last = periodEnd(`m:${ym}`);
  const weeks: (string | null)[][] = [];
  for (let w = weekStart(first); w <= last; w = addDays(w, 7))
    weeks.push(Array.from({ length: 7 }, (_, i) => {
      const d = addDays(w, i);
      return d.slice(0, 7) === ym ? d : null;
    }));
  return weeks;
}

/** The month before or after "YYYY-MM". */
export const stepMonth = monthAfter;

/**
 * Where a day without a record leads: the nearest recorded day before and
 * after it, among the days known (newest first, as the store lists them).
 */
export function nearestDays(days: readonly string[], date: string): { before: string | null; after: string | null } {
  let before: string | null = null;
  let after: string | null = null;
  for (const d of days) {
    if (d < date && (before === null || d > before)) before = d;
    if (d > date && (after === null || d < after)) after = d;
  }
  return { before, after };
}
