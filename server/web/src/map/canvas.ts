// Routes without a base map, on a plain canvas: what the app draws when the
// offline basemap is missing (BaseMapPolicy.Outcome.NoBasemap), and whenever
// MapLibre or the base map is not available. Web Mercator, so it lines up
// with MapLibre's maps. It draws the names of stays and reports the row
// under the pointer, as the MapLibre map does.

import type { Insets, MapContent } from "./content";
import { boundsOf, highlightBounds, inGroup, visibleLabels } from "./content";
import type { MapEvents } from "./gl";

const TILE = 256;
const MAX_ZOOM = 18;
const MIN_ZOOM = 1;

const mx = (lon: number) => (lon + 180) / 360;
const my = (lat: number) => {
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};

export interface View {
  /** centre in Mercator units [0, 1] */
  x: number;
  y: number;
  zoom: number;
}

function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/** The view that shows the bounds inside the map less the insets (the overlays and a margin). */
export function fitView(b: [number, number, number, number] | null, w: number, h: number, pad: Insets = NO_INSETS, maxZoom = 16): View {
  if (!b) return { x: mx(139.7), y: my(35.68), zoom: 9 };
  const [W, S, E, N] = b;
  const x0 = mx(W);
  const x1 = mx(E);
  const y0 = my(N);
  const y1 = my(S);
  const iw = Math.max(w - pad.left - pad.right, 1);
  const ih = Math.max(h - pad.top - pad.bottom, 1);
  const span = Math.max(x1 - x0, 1e-9);
  const spanY = Math.max(y1 - y0, 1e-9);
  const zoom = Math.max(MIN_ZOOM, Math.min(maxZoom, Math.log2(Math.min(iw / (span * TILE), ih / (spanY * TILE)))));
  const scale = TILE * 2 ** zoom;
  // The centre of the content at the centre of the room left by the insets.
  return { x: (x0 + x1) / 2 - (pad.left - pad.right) / 2 / scale, y: (y0 + y1) / 2 - (pad.top - pad.bottom) / 2 / scale, zoom };
}

interface Projected {
  px: (lon: number) => number;
  py: (lat: number) => number;
}

function project(v: View, w: number, h: number): Projected {
  const scale = TILE * 2 ** v.zoom;
  return { px: (lon) => (mx(lon) - v.x) * scale + w / 2, py: (lat) => (my(lat) - v.y) * scale + h / 2 };
}

/** Draws the content on a canvas at a view; `hover` is the row drawn wider. */
export function draw(canvas: HTMLCanvasElement, c: MapContent, v: View, hover: string | null = null): void {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = token("--map-land", "#f3f0ea");
  g.fillRect(0, 0, w, h);
  const { px, py } = project(v, w, h);
  const scale = TILE * 2 ** v.zoom;
  const halo = token("--map-halo", "#ffffff");
  const node = token("--node", "#0b6e62");
  const primary = token("--primary", "#00695c");
  const today = token("--today", "#d9540a");
  const fg = token("--fg", "#161d1b");
  const on = (group: string) => hover !== null && inGroup(group, hover);
  g.lineCap = "round";
  g.lineJoin = "round";
  const line = (coords: [number, number][]) => {
    g.beginPath();
    coords.forEach(([lon, lat], i) => (i ? g.lineTo(px(lon), py(lat)) : g.moveTo(px(lon), py(lat))));
    g.stroke();
  };
  // Halos first, so that crossing routes stay readable (3:1 on both themes).
  for (const r of c.routes) {
    g.globalAlpha = r.dim && !on(r.group) ? 0.4 : 1;
    g.strokeStyle = halo;
    g.lineWidth = (r.highlight ? 11 : 8) + (on(r.group) ? 3 : 0);
    g.setLineDash([]);
    line(r.coords);
  }
  for (const r of c.routes) {
    g.globalAlpha = on(r.group) ? 1 : (r.dim ? 0.3 : 1) * (r.faint ? 0.45 : 1);
    g.strokeStyle = r.dashed ? today : r.color;
    g.lineWidth = (r.highlight ? 7 : 4.5) + (on(r.group) ? 2.5 : 0);
    // 記録なし: dots (round caps on near-zero dashes).
    g.setLineDash(r.dashed ? [9, 6] : r.gap ? [0.1, 9] : []);
    line(r.coords);
  }
  g.setLineDash([]);
  for (const s of c.stays) {
    const x = px(s.lon);
    const y = py(s.lat);
    g.globalAlpha = s.dim && !on(s.group) ? 0.45 : 1;
    if (s.highlight) {
      g.beginPath();
      g.arc(x, y, 15, 0, 2 * Math.PI);
      g.strokeStyle = primary;
      g.lineWidth = 3;
      g.stroke();
    }
    g.beginPath();
    g.arc(x, y, on(s.group) ? 9 : s.highlight ? 8 : 6.5, 0, 2 * Math.PI);
    g.fillStyle = node;
    g.fill();
    g.strokeStyle = halo;
    g.lineWidth = 2.5;
    g.stroke();
  }
  // The names of stays, with a halo of the map's colour.
  g.font = `700 12px ${token("--sans", "sans-serif")}`;
  g.textBaseline = "middle";
  g.lineWidth = 3.5;
  const named = c.stays.filter((s) => s.label);
  const rects = named.map((s) => ({ x: px(s.lon) + 12, y: py(s.lat) - 8, w: g.measureText(s.label!).width, h: 16 }));
  const keep = visibleLabels(rects, named.map((s) => (s.highlight ? 0 : s.dim ? 2 : 1)));
  for (const [i, s] of named.entries()) {
    if (!s.label || !keep[i]) continue;
    g.globalAlpha = s.dim && !on(s.group) ? 0.55 : 1;
    g.strokeStyle = halo;
    g.strokeText(s.label, px(s.lon) + 12, py(s.lat));
    g.fillStyle = fg;
    g.fillText(s.label, px(s.lon) + 12, py(s.lat));
  }
  g.globalAlpha = 1;
  for (const f of c.fixes) {
    const x = px(f.lon);
    const y = py(f.lat);
    const mPerPx = (40_075_016.7 * Math.cos((f.lat * Math.PI) / 180)) / scale;
    const r = Number.isFinite(f.acc) ? Math.max(f.acc / mPerPx, 10) : 10;
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.globalAlpha = 0.14;
    g.fillStyle = primary;
    g.fill();
    g.globalAlpha = 0.5;
    g.strokeStyle = primary;
    g.lineWidth = 1.5;
    g.stroke();
    g.globalAlpha = 1;
    g.beginPath();
    g.arc(x, y, 8, 0, 2 * Math.PI);
    g.fillStyle = f.color ?? primary;
    g.fill();
    g.strokeStyle = halo;
    g.lineWidth = 3;
    g.stroke();
  }
}

/** Distance in px from a point to a segment. */
function segDist(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = dx || dy ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

/** The row drawn under a point (a stay before a route), within `tol` px. */
export function hitTest(c: MapContent, v: View, w: number, h: number, x: number, y: number, tol = 8): string | null {
  const { px, py } = project(v, w, h);
  for (const s of c.stays) if (Math.hypot(px(s.lon) - x, py(s.lat) - y) <= tol + 4) return s.group;
  let best: string | null = null;
  let bestD = tol;
  for (const r of c.routes)
    for (let i = 1; i < r.coords.length; i++) {
      const [a, b] = [r.coords[i - 1]!, r.coords[i]!];
      const d = segDist(x, y, px(a[0]), py(a[1]), px(b[0]), py(b[1]));
      if (d <= bestD) {
        bestD = d;
        best = r.group;
      }
    }
  return best;
}

/** An interactive canvas map: drag, wheel, buttons and keys. */
export class CanvasMap {
  readonly canvas: HTMLCanvasElement;
  private view: View | null = null;
  private content: MapContent = { routes: [], stays: [], fixes: [] };
  private hovered: string | null = null;
  private padding: (w: number, h: number) => Insets = () => ({ top: 24, right: 24, bottom: 24, left: 24 });
  private events: MapEvents | null = null;
  private readonly ro: ResizeObserver;
  private readonly mo: MutationObserver;
  private readonly mq: MediaQueryList;
  private readonly redraw = () => this.render();
  private readonly listeners = new AbortController();

  constructor(private readonly host: HTMLElement) {
    this.canvas = document.createElement("canvas");
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.style.width = "100%";
    this.canvas.style.height = "100%";
    host.appendChild(this.canvas);
    this.ro = new ResizeObserver(this.redraw);
    this.ro.observe(host);
    this.mo = new MutationObserver(this.redraw);
    this.mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    this.mq = matchMedia("(prefers-color-scheme: dark)");
    this.mq.addEventListener("change", this.redraw);
    this.bind();
  }

  private bind(): void {
    let drag: { x: number; y: number; moved: number } | null = null;
    let last: string | null = null;
    const el = this.host;
    const o = { signal: this.listeners.signal };
    const at = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return this.view ? hitTest(this.content, this.view, el.clientWidth, el.clientHeight, e.clientX - r.left, e.clientY - r.top) : null;
    };
    el.addEventListener(
      "pointerdown",
      (e) => {
        drag = { x: e.clientX, y: e.clientY, moved: 0 };
        el.setPointerCapture(e.pointerId);
      },
      o,
    );
    el.addEventListener(
      "pointermove",
      (e) => {
        if (!drag) {
          if (e.pointerType !== "mouse") return;
          const g = at(e);
          el.style.cursor = g ? "pointer" : "";
          if (g !== last) {
            last = g;
            this.events?.hover(g);
          }
          return;
        }
        if (!this.view) return;
        const s = TILE * 2 ** this.view.zoom;
        drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
        this.view.x -= (e.clientX - drag.x) / s;
        this.view.y -= (e.clientY - drag.y) / s;
        drag.x = e.clientX;
        drag.y = e.clientY;
        this.render();
      },
      o,
    );
    el.addEventListener(
      "pointerup",
      (e) => {
        const tap = drag && drag.moved < 6;
        drag = null;
        const g = tap ? at(e) : null;
        if (g) this.events?.pick(g);
      },
      o,
    );
    el.addEventListener("pointercancel", () => (drag = null), o);
    el.addEventListener(
      "pointerleave",
      () => {
        if (last === null) return;
        last = null;
        this.events?.hover(null);
      },
      o,
    );
    el.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        this.zoomBy(e.deltaY < 0 ? 0.5 : -0.5);
      },
      { passive: false, signal: this.listeners.signal },
    );
    el.addEventListener("dblclick", () => this.zoomBy(1), o);
    el.addEventListener(
      "keydown",
      (e) => {
        if (!this.view) return;
        const step = 0.1 * (this.host.clientWidth / (TILE * 2 ** this.view.zoom));
        const pan: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
        const m = pan[e.key];
        if (m) {
          this.view.x += m[0];
          this.view.y += m[1];
          this.render();
        } else if (e.key === "+" || e.key === "=") this.zoomBy(1);
        else if (e.key === "-" || e.key === "−") this.zoomBy(-1);
        else if (e.key === "0") this.fit();
        else return;
        e.preventDefault();
      },
      o,
    );
  }

  setEvents(ev: MapEvents | null): void {
    this.events = ev;
  }

  setPadding(f: (w: number, h: number) => Insets): void {
    this.padding = f;
  }

  setContent(c: MapContent, fit = true): void {
    this.content = c;
    if (fit || !this.view) this.view = null;
    this.render();
  }

  setHover(target: string | null): void {
    this.hovered = target;
    this.render();
  }

  zoomBy(d: number): void {
    if (!this.view) return;
    this.view.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, this.view.zoom + d));
    this.render();
  }

  fit(): void {
    this.view = null;
    this.render();
  }

  resize(): void {
    this.render();
  }

  private render(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return;
    this.view ??= fitView(highlightBounds(this.content) ?? boundsOf(this.content), w, h, this.padding(w, h));
    draw(this.canvas, this.content, this.view, this.hovered);
  }

  destroy(): void {
    this.listeners.abort();
    this.ro.disconnect();
    this.mo.disconnect();
    this.mq.removeEventListener("change", this.redraw);
    this.canvas.remove();
  }
}
