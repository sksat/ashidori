// The viewer's presentation rules that need no DOM: periods and the
// calendar, the map's fit padding and labels, the list sheet, the time
// format and the dark map styles.

import { describe, expect, it } from "vitest";
import { fitPadding, visibleLabels } from "../src/map/content";
import { darkVariant, onlineStyle, planBase } from "../src/map/styles";
import { dateText, shortTime, whenText } from "../src/ui/format";
import { inPeriod, monthGrid, nearestDays, periodEnd, periodKey, periodLabel, periodStart, stepPeriod, unitOf } from "../src/ui/period";
import { sheetHeights, snap } from "../src/ui/sheet";

const at = (s: string) => new Date(s).getTime();

describe("periods", () => {
  it("keys a day, its week (Monday) and its month", () => {
    expect(periodKey("day", "2026-10-07")).toBe("2026-10-07");
    expect(periodKey("week", "2026-10-07")).toBe("w:2026-10-05");
    expect(periodKey("week", "2026-10-11")).toBe("w:2026-10-05");
    expect(periodKey("month", "2026-10-07")).toBe("m:2026-10");
    expect(unitOf("w:2026-10-05")).toBe("week");
    expect(unitOf("m:2026-10")).toBe("month");
    expect(unitOf("2026-10-05")).toBe("day");
  });

  it("knows their first and last days, across months and years", () => {
    expect([periodStart("w:2026-09-28"), periodEnd("w:2026-09-28")]).toEqual(["2026-09-28", "2026-10-04"]);
    expect([periodStart("m:2026-02"), periodEnd("m:2026-02")]).toEqual(["2026-02-01", "2026-02-28"]);
    expect(periodEnd("m:2028-02")).toBe("2028-02-29");
    expect(periodEnd("m:2026-12")).toBe("2026-12-31");
    expect(inPeriod("m:2026-10", "2026-10-31")).toBe(true);
    expect(inPeriod("m:2026-10", "2026-11-01")).toBe(false);
  });

  it("steps to the period before and after", () => {
    expect(stepPeriod("2026-03-01", -1)).toBe("2026-02-28");
    expect(stepPeriod("w:2026-12-28", 1)).toBe("w:2027-01-04");
    expect(stepPeriod("m:2026-01", -1)).toBe("m:2025-12");
    expect(stepPeriod("m:2026-12", 1)).toBe("m:2027-01");
  });

  it("labels today, yesterday, this week and this month", () => {
    const today = "2026-10-06";
    expect(periodLabel("2026-10-06", today)).toEqual({ rel: "今日", text: "10月6日 (火)" });
    expect(periodLabel("2026-10-05", today)).toEqual({ rel: "昨日", text: "10月5日 (月)" });
    expect(periodLabel("2026-10-01", today)).toEqual({ rel: "", text: "10月1日 (木)" });
    expect(periodLabel("w:2026-10-05", today)).toEqual({ rel: "今週", text: "10/5〜10/11" });
    expect(periodLabel("m:2026-10", today)).toEqual({ rel: "今月", text: "2026年10月" });
  });

  it("lays out a month Monday first, with blanks outside it", () => {
    const g = monthGrid("2026-10");
    expect(g[0]).toEqual([null, null, null, "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]);
    expect(g.at(-1)).toEqual(["2026-10-26", "2026-10-27", "2026-10-28", "2026-10-29", "2026-10-30", "2026-10-31", null]);
    expect(g.flat().filter(Boolean)).toHaveLength(31);
  });

  it("finds the nearest recorded days around a day without one", () => {
    const days = ["2026-10-05", "2026-08-03", "2026-08-01"];
    expect(nearestDays(days, "2026-09-10")).toEqual({ before: "2026-08-03", after: "2026-10-05" });
    expect(nearestDays(days, "2026-12-07")).toEqual({ before: "2026-10-05", after: null });
    expect(nearestDays(days, "2026-07-01")).toEqual({ before: null, after: "2026-08-01" });
  });
});

describe("the map", () => {
  it("fits inside what the overlays leave, with a margin", () => {
    expect(fitPadding(1000, 800, { top: 60, right: 70, bottom: 90, left: 0 }, 20)).toEqual({ top: 80, right: 90, bottom: 110, left: 20 });
  });

  it("shrinks the padding on a small map, keeping a third of it for the content", () => {
    const p = fitPadding(300, 300, { top: 150, right: 0, bottom: 150, left: 0 }, 20);
    expect(300 - p.top - p.bottom).toBeGreaterThanOrEqual(99);
    expect(p.top).toBe(p.bottom);
  });

  it("draws a name only where it does not overlap one drawn before, the selected first", () => {
    const a = { x: 0, y: 0, w: 50, h: 16 };
    const b = { x: 30, y: 4, w: 50, h: 16 };
    const c = { x: 200, y: 0, w: 50, h: 16 };
    expect(visibleLabels([a, b, c], [1, 1, 1])).toEqual([true, false, true]);
    expect(visibleLabels([a, b, c], [1, 0, 1])).toEqual([false, true, true]);
  });

  it("uses OpenFreeMap's dark style in the dark theme, and dims the others", () => {
    expect(onlineStyle("ofm-liberty", true)).toBe("https://tiles.openfreemap.org/styles/dark");
    expect(onlineStyle("ofm-positron", true)).toBe("https://tiles.openfreemap.org/styles/dark");
    expect(onlineStyle("ofm-liberty")).toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(darkVariant("gsi-pale")).toBe("dimmed");
    expect(darkVariant("offline")).toBe("dimmed");
    expect(planBase("gsi-std", false, false, true)).toEqual(planBase("gsi-std", false, false, false));
  });
});

describe("the list sheet on a phone", () => {
  it("has three heights: the header, half and nearly all", () => {
    expect(sheetHeights(700, 180)).toEqual({ peek: 180, half: 350, full: 628 });
  });

  it("ends a drag at the nearest height, or the next one after a flick", () => {
    const hs = sheetHeights(700, 180);
    expect(snap(hs, 300)).toBe("half");
    expect(snap(hs, 200)).toBe("peek");
    expect(snap(hs, 380, 1.2)).toBe("full");
    expect(snap(hs, 330, -1.2)).toBe("peek");
  });
});

describe("one time format", () => {
  const now = at("2026-12-07T10:00:00+09:00");
  it("writes dates as the app does, with the year only when it is not this one", () => {
    expect(dateText(at("2026-10-06T00:29:00+09:00"), now)).toBe("10月6日");
    expect(dateText(at("2025-10-06T00:29:00+09:00"), now)).toBe("2025年10月6日");
    expect(shortTime(at("2026-10-06T00:29:00+09:00"), now)).toBe("10月6日 0:29");
  });

  it("writes only the time for today", () => {
    expect(whenText(at("2026-12-07T08:05:00+09:00"), now)).toBe("8:05");
    expect(whenText(at("2026-12-06T23:50:00+09:00"), now)).toBe("12月6日 23:50");
  });
});
