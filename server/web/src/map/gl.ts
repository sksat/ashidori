// MapLibre GL JS, loaded on demand from the copy under __MAPLIBRE_PATH__
// (vite.config.ts), with a base map: an online style (map/styles.ts), the
// offline basemap read in this browser (map/basemap.ts), or a plain
// background. Routes, stays and the last fix are GeoJSON layers; the names
// of stays are markers next to their points. A base map without a dark
// style of its own is dimmed in the dark theme by a translucent layer
// between it and the routes.

import type * as ML from "maplibre-gl";
import type { Insets, MapContent } from "./content";
import { boundsOf, highlightBounds, inGroup, visibleLabels } from "./content";

type MapLibre = typeof ML;

/** A base map: the style (a URL or inline) and the protocols it needs. */
export interface BaseStyle {
  style: string | ML.StyleSpecification;
  install?(addProtocol: (name: string, action: ML.AddProtocolAction) => void): void;
}

export interface GlOptions {
  /** Opacity of the dark layer over the base map (0: none). */
  dim?: number;
}

/** What a map reports back: the row under the pointer, and the row tapped. */
export interface MapEvents {
  hover(group: string | null): void;
  pick(group: string): void;
}

let lib: Promise<MapLibre> | null = null;

/** Loads MapLibre and its stylesheet once. Rejects without WebGL. */
export function loadMapLibre(): Promise<MapLibre> {
  lib ??= (async () => {
    const probe = document.createElement("canvas");
    if (!probe.getContext("webgl2") && !probe.getContext("webgl")) throw new Error("WebGL is not available");
    if (!document.querySelector("link[data-maplibre]")) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = `${__MAPLIBRE_PATH__}maplibre-gl.css`;
      css.setAttribute("data-maplibre", "");
      document.head.appendChild(css);
    }
    const url = `${__MAPLIBRE_PATH__}maplibre-gl.mjs`;
    return (await import(/* @vite-ignore */ url)) as MapLibre;
  })();
  lib.catch(() => (lib = null));
  return lib;
}

function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function geojson(c: MapContent, primary: string) {
  return {
    routes: {
      type: "FeatureCollection" as const,
      features: c.routes.map((r, i) => ({
        type: "Feature" as const,
        id: i,
        properties: {
          color: r.color,
          dashed: r.dashed,
          gap: r.gap,
          group: r.group,
          opacity: (r.dim ? 0.3 : 1) * (r.faint ? 0.45 : 1),
          halo: r.dim ? 0.4 : 1,
          width: r.highlight ? 7 : 4.5,
          haloWidth: r.highlight ? 11 : 8,
        },
        geometry: { type: "LineString" as const, coordinates: r.coords },
      })),
    },
    stays: {
      type: "FeatureCollection" as const,
      features: c.stays.map((s, i) => ({
        type: "Feature" as const,
        id: i,
        properties: { hl: s.highlight, group: s.group, opacity: s.dim ? 0.45 : 1 },
        geometry: { type: "Point" as const, coordinates: [s.lon, s.lat] },
      })),
    },
    fixes: {
      type: "FeatureCollection" as const,
      features: c.fixes.map((f) => ({
        type: "Feature" as const,
        properties: { acc: Number.isFinite(f.acc) ? f.acc : 0, color: f.color ?? primary },
        geometry: { type: "Point" as const, coordinates: [f.lon, f.lat] },
      })),
    },
  };
}

const HOVER: ML.ExpressionSpecification = ["boolean", ["feature-state", "hover"], false];

export class GlMap {
  private map: ML.Map | null = null;
  private content: MapContent = { routes: [], stays: [], fixes: [] };
  private ready = false;
  private markers: ML.Marker[] = [];
  private hovered: string | null = null;
  private padding: (w: number, h: number) => Insets = () => ({ top: 24, right: 24, bottom: 24, left: 24 });
  private events: MapEvents | null = null;

  private constructor(
    private readonly ml: MapLibre,
    private readonly host: HTMLElement,
  ) {}

  /** `base` null draws a plain background. Rejects if the style cannot be loaded. */
  static async create(host: HTMLElement, base: BaseStyle | null, opts: GlOptions = {}): Promise<GlMap> {
    const ml = await loadMapLibre();
    ml.setWorkerUrl(`${__MAPLIBRE_PATH__}maplibre-gl-worker.mjs`);
    base?.install?.((name, action) => ml.addProtocol(name, action));
    const g = new GlMap(ml, host);
    const style: string | ML.StyleSpecification =
      base?.style ?? { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": token("--map-land", "#f3f0ea") } }] };
    const map = new ml.Map({
      container: host,
      style,
      attributionControl: false,
      center: [139.7, 35.68],
      zoom: 9,
      maxZoom: 17,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      // The UI's own label: the map is not read out (the timeline is the alternative).
      cooperativeGestures: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    g.map = map;
    host.querySelector("canvas")?.setAttribute("aria-hidden", "true");
    try {
      await new Promise<void>((resolve, reject) => {
        map.once("load", () => resolve());
        // Before "load", an error without a source is the style's own (offline, blocked).
        const failed = (e: ML.ErrorEvent & { sourceId?: string }) => {
          if (!e.sourceId) reject(e.error ?? new Error("map style unavailable"));
        };
        map.on("error", failed);
        map.once("load", () => map.off("error", failed));
      });
    } catch (e) {
      map.remove();
      throw e;
    }
    g.addLayers(base ? (opts.dim ?? 0) : 0);
    g.bindPointer();
    g.ready = true;
    g.apply(true);
    return g;
  }

  private addLayers(dim: number): void {
    const map = this.map!;
    const empty = { type: "FeatureCollection" as const, features: [] };
    for (const id of ["ash-routes", "ash-stays", "ash-fixes"]) map.addSource(id, { type: "geojson", data: empty });
    if (dim > 0) map.addLayer({ id: "ash-dim", type: "background", paint: { "background-color": "#0b100f", "background-opacity": dim } });
    const halo = token("--map-halo", "#ffffff");
    map.addLayer({
      id: "ash-fix-acc",
      type: "circle",
      source: "ash-fixes",
      paint: {
        // Accuracy in metres to pixels at the zoom (Web Mercator).
        // (512 px tiles: 78271.517 m per pixel at zoom 0, ignoring the latitude.)
        "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 0, ["/", ["get", "acc"], 78271.517], 22, ["/", ["get", "acc"], 0.018661]],
        "circle-color": ["get", "color"],
        "circle-opacity": 0.14,
        "circle-stroke-color": ["get", "color"],
        "circle-stroke-opacity": 0.5,
        "circle-stroke-width": 1.5,
      },
    });
    const width = ["case", HOVER, ["+", ["get", "width"], 2.5], ["get", "width"]] as ML.ExpressionSpecification;
    const opacity = ["case", HOVER, 1, ["get", "opacity"]] as ML.ExpressionSpecification;
    map.addLayer({
      id: "ash-route-halo",
      type: "line",
      source: "ash-routes",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": halo,
        "line-width": ["case", HOVER, ["+", ["get", "haloWidth"], 3], ["get", "haloWidth"]],
        "line-opacity": ["case", HOVER, 1, ["get", "halo"]],
      },
    });
    map.addLayer({
      id: "ash-route",
      type: "line",
      source: "ash-routes",
      filter: ["all", ["!", ["get", "dashed"]], ["!", ["get", "gap"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": width, "line-opacity": opacity },
    });
    // 記録なし: grey dots from where the record stopped to where it resumed.
    map.addLayer({
      id: "ash-route-gap",
      type: "line",
      source: "ash-routes",
      filter: ["get", "gap"],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": ["get", "color"], "line-width": width, "line-opacity": opacity, "line-dasharray": [0.1, 2] },
    });
    map.addLayer({
      id: "ash-route-today",
      type: "line",
      source: "ash-routes",
      filter: ["get", "dashed"],
      layout: { "line-join": "round" },
      paint: { "line-color": token("--today", "#d9540a"), "line-width": width, "line-opacity": opacity, "line-dasharray": [2, 1.3] },
    });
    map.addLayer({
      id: "ash-stay",
      type: "circle",
      source: "ash-stays",
      paint: {
        "circle-radius": ["case", HOVER, 9, ["get", "hl"], 8, 6.5],
        "circle-color": token("--node", "#0b6e62"),
        "circle-opacity": ["case", HOVER, 1, ["get", "opacity"]],
        "circle-stroke-color": halo,
        "circle-stroke-width": 2.5,
        "circle-stroke-opacity": ["case", HOVER, 1, ["get", "opacity"]],
      },
    });
    map.addLayer({
      id: "ash-fix",
      type: "circle",
      source: "ash-fixes",
      paint: { "circle-radius": 8, "circle-color": ["get", "color"], "circle-stroke-color": halo, "circle-stroke-width": 3 },
    });
  }

  /** The row under the pointer (a stay before a route), within a few pixels. */
  private groupAt(p: ML.Point): string | null {
    const map = this.map!;
    const box: [ML.PointLike, ML.PointLike] = [
      [p.x - 6, p.y - 6],
      [p.x + 6, p.y + 6],
    ];
    const fs = map.queryRenderedFeatures(box, { layers: ["ash-stay", "ash-route-halo"] });
    const f = fs.find((x) => x.layer.id === "ash-stay") ?? fs[0];
    const g = f?.properties?.group;
    return typeof g === "string" ? g : null;
  }

  private bindPointer(): void {
    const map = this.map!;
    let last: string | null = null;
    map.on("mousemove", (e) => {
      const g = this.groupAt(e.point);
      map.getCanvas().style.cursor = g ? "pointer" : "";
      if (g === last) return;
      last = g;
      this.events?.hover(g);
    });
    map.on("mouseout", () => {
      if (last === null) return;
      last = null;
      this.events?.hover(null);
    });
    map.on("click", (e) => {
      const g = this.groupAt(e.point);
      if (g) this.events?.pick(g);
    });
    map.on("zoomend", this.declutter);
  }

  setEvents(ev: MapEvents | null): void {
    this.events = ev;
  }

  setPadding(f: (w: number, h: number) => Insets): void {
    this.padding = f;
  }

  setContent(c: MapContent, fit = true, animate = false): void {
    this.content = c;
    if (this.ready) this.apply(fit, animate);
  }

  /** Draws the parts of a row (or of a day) wider, without moving the map. */
  setHover(target: string | null): void {
    this.hovered = target;
    if (!this.ready || !this.map) return;
    const set = (source: string, items: { group: string }[]) =>
      items.forEach((it, id) => this.map!.setFeatureState({ source, id }, { hover: target !== null && inGroup(it.group, target) }));
    set("ash-routes", this.content.routes);
    set("ash-stays", this.content.stays);
    for (const m of this.markers) {
      const el = m.getElement();
      el.classList.toggle("hov", target !== null && inGroup(el.dataset.group ?? "", target));
    }
  }

  private apply(fit: boolean, animate = false): void {
    const map = this.map!;
    const d = geojson(this.content, token("--primary", "#00695c"));
    (map.getSource("ash-routes") as ML.GeoJSONSource).setData(d.routes);
    (map.getSource("ash-stays") as ML.GeoJSONSource).setData(d.stays);
    (map.getSource("ash-fixes") as ML.GeoJSONSource).setData(d.fixes);
    this.placeLabels();
    this.setHover(this.hovered);
    if (fit) this.fit(animate);
  }

  /** The names of stays, as markers (text nodes; no glyphs needed from the base map). */
  private placeLabels(): void {
    for (const m of this.markers) m.remove();
    this.markers = [];
    for (const s of this.content.stays) {
      if (!s.label) continue;
      const el = document.createElement("div");
      el.className = `staylabel${s.dim ? " dim" : ""}${s.highlight ? " hl" : ""}`;
      el.dataset.group = s.group;
      el.setAttribute("aria-hidden", "true");
      el.textContent = s.label;
      this.markers.push(new this.ml.Marker({ element: el, anchor: "left", offset: [11, 0] }).setLngLat([s.lon, s.lat]).addTo(this.map!));
    }
    this.declutter();
  }

  /** Hides the names that would overlap one drawn before them (the selected first). */
  private readonly declutter = () => {
    const map = this.map;
    if (!map || !this.markers.length) return;
    const items = this.markers.map((m) => {
      const el = m.getElement();
      const p = map.project(m.getLngLat());
      return { el, rect: { x: p.x + 11, y: p.y - el.offsetHeight / 2, w: el.offsetWidth, h: el.offsetHeight }, rank: el.classList.contains("hl") ? 0 : el.classList.contains("dim") ? 2 : 1 };
    });
    const shown = visibleLabels(items.map((i) => i.rect), items.map((i) => i.rank));
    items.forEach((it, i) => it.el.classList.toggle("off", !shown[i]));
  };

  fit(animate = false): void {
    const b = highlightBounds(this.content) ?? boundsOf(this.content);
    if (!b || !this.map) return;
    const [w, s, e, n] = b;
    const c = this.map.getContainer();
    const padding = this.padding(c.clientWidth, c.clientHeight);
    // A single point: a small box around it, so that the padding still applies.
    const d = w === e && s === n ? 0.002 : 0;
    this.map.fitBounds([w - d, s - d, e + d, n + d], { padding, maxZoom: 16, duration: animate && !reduceMotion() ? 450 : 0 });
  }

  zoomBy(d: number): void {
    this.map?.zoomTo(this.map.getZoom() + d, { duration: 150 });
  }

  /** Re-reads the container's size (the sheet or the layout changed it). */
  resize(): void {
    this.map?.resize();
  }

  /** Key '0' fits (MapLibre handles arrows and +/-). */
  bindKeys(el: HTMLElement): void {
    el.addEventListener("keydown", (e) => {
      if (e.key === "0") {
        this.fit();
        e.preventDefault();
      }
    });
  }

  destroy(): void {
    for (const m of this.markers) m.remove();
    this.markers = [];
    this.map?.remove();
    this.map = null;
    void this.host;
  }
}
