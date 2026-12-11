// What a map draws: routes per leg in the mode's colour, stays as points
// with their names on a day's map, and the last fix with its accuracy
// circle. One device at a time (docs/web-ui.md, "地図"). Every route and
// stay carries the row it belongs to, so that a row and its part of the
// map can be highlighted together.

import type { DayData } from "../data/store";
import { isUncertain, modeInfo, PALETTE, type ModeKey, type Visit } from "../data/model";

export interface MapRoute {
  coords: [number, number][];
  mode: ModeKey;
  color: string;
  /** Today's thinned route (not synced yet; kept for when it is). */
  dashed: boolean;
  /** Low-accuracy leg: drawn faint. */
  faint: boolean;
  /** A stretch without a record (記録なし): a dotted grey line between its ends. */
  gap: boolean;
  highlight: boolean;
  dim: boolean;
  /** The row it belongs to: `${date}/${index}` (groupOf), for hover and picking. */
  group: string;
}

export interface MapStay {
  lon: number;
  lat: number;
  highlight: boolean;
  dim: boolean;
  group: string;
  /** The place's name, drawn next to the point (a day's map only). */
  label: string | null;
}

export interface MapFix {
  lon: number;
  lat: number;
  /** metres; NaN when unknown */
  acc: number;
  /** CSS colour (recording mode), or null for the primary colour */
  color: string | null;
}

export interface MapContent {
  routes: MapRoute[];
  stays: MapStay[];
  fixes: MapFix[];
}

export const EMPTY: MapContent = { routes: [], stays: [], fixes: [] };

/** Selected row of a day: index into the day's segments. */
export interface Highlight {
  date: string;
  index: number;
}

/** The group of a row; a whole day is its date. */
export const groupOf = (date: string, index: number) => `${date}/${index}`;

/** Whether a drawn thing of `group` belongs to `target` (a row, or a whole day). */
export const inGroup = (group: string, target: string) => group === target || group.startsWith(`${target}/`);

export interface ContentOptions {
  /** The last fix (today). */
  fixes?: MapFix[];
  /** The names of the stays, drawn next to them (a day's map). */
  nameOf?: (v: Visit) => string;
}

export function contentOf(days: readonly DayData[], hl: Highlight | null = null, opts: ContentOptions | MapFix[] = {}): MapContent {
  const { fixes = [], nameOf } = Array.isArray(opts) ? { fixes: opts, nameOf: undefined } : opts;
  const routes: MapRoute[] = [];
  const stays: MapStay[] = [];
  /** A name once per place: the same place twice a day (自宅 in the morning and at night) is not labelled twice. */
  const named: [string, number, number][] = [];
  const label = (v: Visit, hl: boolean): string | null => {
    const n = nameOf?.(v) ?? null;
    if (n === null || (!hl && named.some(([m, lat, lon]) => m === n && Math.abs(lat - v.lat) < 0.003 && Math.abs(lon - v.lon) < 0.004))) return null;
    named.push([n, v.lat, v.lon]);
    return n;
  };
  for (const d of days) {
    const seen = new Set<string>();
    d.segments.forEach((s, i) => {
      const isHl = !!hl && hl.date === d.date && hl.index === i;
      const dim = !!hl && !isHl;
      const group = groupOf(d.date, i);
      if (s.type === "visit") {
        const k = `${s.lat.toFixed(4)},${s.lon.toFixed(4)}`;
        if (seen.has(k) && !isHl) return;
        seen.add(k);
        stays.push({ lon: s.lon, lat: s.lat, highlight: isHl, dim, group, label: label(s, isHl) });
        return;
      }
      if (s.type === "unrecorded") {
        const coords: [number, number][] = [
          [s.from.lon, s.from.lat],
          [s.to.lon, s.to.lat],
        ];
        routes.push({ coords, mode: "UNKNOWN_ACTIVITY_TYPE", color: PALETTE.unrecorded, dashed: false, faint: false, gap: true, highlight: isHl, dim, group });
        return;
      }
      for (const l of s.legs) {
        const coords = s.path.filter((f) => f.time >= l.start && f.time <= l.end).map((f): [number, number] => [f.lon, f.lat]);
        if (coords.length < 2) continue;
        routes.push({ coords, mode: l.mode, color: modeInfo(l.mode).color, dashed: false, faint: isUncertain(l), gap: false, highlight: isHl, dim, group });
      }
    });
  }
  return { routes, stays, fixes };
}

/** [west, south, east, north], or null when empty. */
export function boundsOf(c: MapContent): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  const add = (lon: number, lat: number) => {
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  };
  for (const r of c.routes) for (const [lon, lat] of r.coords) add(lon, lat);
  for (const p of c.stays) add(p.lon, p.lat);
  for (const f of c.fixes) add(f.lon, f.lat);
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

/** Bounds of the highlighted part, if any (the map zooms to it). */
export function highlightBounds(c: MapContent): [number, number, number, number] | null {
  return boundsOf({ routes: c.routes.filter((r) => r.highlight), stays: c.stays.filter((s) => s.highlight), fixes: [] });
}

/** Modes drawn, in the app's order, for the legend. */
export function legendModes(c: MapContent): ModeKey[] {
  const set = new Set(c.routes.filter((r) => !r.gap).map((r) => r.mode));
  return [...set];
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Which names to draw: in the order of `rank` (lower first, then as given),
 * each one that does not overlap a name already kept.
 */
export function visibleLabels(rects: readonly Rect[], rank: readonly number[]): boolean[] {
  const order = rects.map((_, i) => i).sort((a, b) => rank[a]! - rank[b]! || a - b);
  const kept: Rect[] = [];
  const out = rects.map(() => false);
  const gap = 2;
  for (const i of order) {
    const r = rects[i]!;
    if (kept.some((k) => r.x < k.x + k.w + gap && k.x < r.x + r.w + gap && r.y < k.y + k.h + gap && k.y < r.y + r.h + gap)) continue;
    kept.push(r);
    out[i] = true;
  }
  return out;
}

/** Room around the content when the map fits it, in px: what the map's own overlays cover. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * Padding that keeps the content clear of the overlays, shrunk evenly when
 * the overlays leave less than a third of the map in either direction.
 */
export function fitPadding(w: number, h: number, covered: Insets, margin = 24): Insets {
  const p = { top: covered.top + margin, right: covered.right + margin, bottom: covered.bottom + margin, left: covered.left + margin };
  const squeeze = (a: number, b: number, size: number): [number, number] => {
    const room = size / 3;
    if (size - a - b >= room) return [a, b];
    const k = Math.max(0, size - room) / Math.max(a + b, 1);
    return [a * k, b * k];
  };
  [p.left, p.right] = squeeze(p.left, p.right, w);
  [p.top, p.bottom] = squeeze(p.top, p.bottom, h);
  return { top: Math.round(p.top), right: Math.round(p.right), bottom: Math.round(p.bottom), left: Math.round(p.left) };
}
