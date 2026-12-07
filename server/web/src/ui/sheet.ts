// The list over the map on a phone: a bottom sheet with three heights, as
// the app's map tab (TimelineScreen). Lowered, it shows its header (the
// date, the unit and the totals); half, the list with the map above; full,
// the list with a strip of the map. The handle is a button (it steps
// through the heights) and can be dragged, as can the totals.

export type SheetState = "peek" | "half" | "full";

const ORDER: SheetState[] = ["peek", "half", "full"];
const LABEL: Record<SheetState, string> = { peek: "一覧を広げる", half: "一覧を最大に広げる", full: "一覧を縮める" };

/** The sheet's heights in an area of `area` px with a header of `head` px. */
export function sheetHeights(area: number, head: number): Record<SheetState, number> {
  const peek = Math.min(head, area * 0.45);
  const full = Math.max(area - 72, peek);
  const half = Math.min(Math.max(area * 0.5, peek + 80), full);
  return { peek, half, full };
}

/** The height a drag ends at: the nearest, or the next one in the drag's direction after a flick. */
export function snap(hs: Record<SheetState, number>, height: number, velocity = 0): SheetState {
  if (Math.abs(velocity) > 0.6) {
    const up = velocity > 0;
    const sorted = ORDER.map((s) => [s, hs[s]] as const);
    const next = up ? sorted.find(([, v]) => v > height + 1) : [...sorted].reverse().find(([, v]) => v < height - 1);
    if (next) return next[0];
  }
  return ORDER.reduce((a, b) => (Math.abs(hs[b] - height) < Math.abs(hs[a] - height) ? b : a));
}

let kept: SheetState = "half";

export class Sheet {
  private heights: Record<SheetState, number> = { peek: 0, half: 0, full: 0 };
  private readonly ro: ResizeObserver;
  private readonly ac = new AbortController();
  private active = false;

  constructor(
    private readonly el: HTMLElement,
    private readonly area: HTMLElement,
    private readonly handle: HTMLButtonElement,
    private readonly head: HTMLElement,
    private readonly drags: HTMLElement[],
    /** The height the sheet covers of the map, and its state (null: not a sheet). */
    private readonly onChange: (cover: number, state: SheetState | null) => void,
  ) {
    const o = { signal: this.ac.signal };
    handle.addEventListener("click", () => this.set(ORDER[(ORDER.indexOf(kept) + 1) % ORDER.length]!), o);
    for (const d of [handle, ...drags]) this.bindDrag(d);
    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(area);
    this.ro.observe(head);
    matchMedia("(max-width: 639px)").addEventListener("change", () => this.layout(), o);
  }

  get state(): SheetState {
    return kept;
  }

  /** Measures the heights, and switches between a sheet (phone) and a side panel. */
  layout(): void {
    this.active = matchMedia("(max-width: 639px)").matches;
    if (!this.active) {
      this.el.style.height = "";
      this.el.removeAttribute("data-sheet");
      this.onChange(0, null);
      return;
    }
    this.heights = sheetHeights(this.area.clientHeight, this.head.offsetHeight + this.handle.offsetHeight);
    this.apply(false);
  }

  set(s: SheetState, animate = true): void {
    kept = s;
    if (this.active) this.apply(animate);
  }

  private apply(animate: boolean): void {
    const hpx = this.heights[kept];
    this.el.dataset.sheet = kept;
    this.el.classList.toggle("anim", animate);
    this.el.style.height = `${Math.round(hpx)}px`;
    this.handle.setAttribute("aria-label", LABEL[kept]);
    this.onChange(hpx, kept);
  }

  private bindDrag(target: HTMLElement): void {
    const o = { signal: this.ac.signal };
    let start: { y: number; h: number; t: number; moved: boolean } | null = null;
    target.addEventListener(
      "pointerdown",
      (e) => {
        // Buttons in the totals' row stay buttons; the handle itself is dragged.
        if (!this.active || (target !== this.handle && (e.target as Element).closest("button, a, input, select") !== null)) return;
        start = { y: e.clientY, h: this.el.offsetHeight, t: e.timeStamp, moved: false };
        target.setPointerCapture(e.pointerId);
      },
      o,
    );
    target.addEventListener(
      "pointermove",
      (e) => {
        if (!start) return;
        const dy = start.y - e.clientY;
        if (!start.moved && Math.abs(dy) < 6) return;
        start.moved = true;
        this.el.classList.remove("anim");
        const h = Math.max(this.heights.peek, Math.min(this.heights.full, start.h + dy));
        this.el.style.height = `${Math.round(h)}px`;
      },
      o,
    );
    const end = (e: PointerEvent) => {
      if (!start) return;
      const s = start;
      start = null;
      if (!s.moved) return;
      // A drag is not a click on the handle.
      target.addEventListener("click", (c) => c.stopImmediatePropagation(), { once: true, capture: true });
      // px per ms upwards, over the whole drag.
      const v = (s.y - e.clientY) / Math.max(e.timeStamp - s.t, 1);
      this.set(snap(this.heights, this.el.offsetHeight, v));
    };
    target.addEventListener("pointerup", end, o);
    target.addEventListener("pointercancel", end, o);
  }

  destroy(): void {
    this.ac.abort();
    this.ro.disconnect();
  }
}
