// State shared by the views.

import type { Sessions, ViewerSession } from "../data/session";
import type { ViewerStore } from "../data/store";

/** タイムライン (the list and the map of a day, week or month) and 端末. */
export type Section = "timeline" | "devices";
export type Unit = "day" | "week" | "month";

export type LoadState = { kind: "loading" } | { kind: "ready" } | { kind: "error"; message: string; status: number | null };

export interface State {
  section: Section;
  unit: Unit;
  device: string | null;
  /** The period shown (ui/period.ts periodKey); "" until the newest day is known. */
  key: string;
  /** The selected row of the day shown: an index into its segments. */
  sel: number | null;
  devSel: string | null;
  /** On a narrow screen, the selected device's details are shown on their own. */
  devOpen: boolean;
  load: LoadState;
  online: boolean;
}

export interface Ctx {
  state: State;
  store: ViewerStore | null;
  session: ViewerSession | null;
  sessions: Sessions;
  /** Re-renders the current section. */
  render(): void;
  go(section: Section, focus?: boolean): void;
  retry(): void;
  unregister(): Promise<void>;
  signIn(s: ViewerSession): Promise<void>;
  /** A pairing completed: keeps its slot secret for the tab (data/slot.ts) and starts the session limits; false if they already passed. */
  paired(s: ViewerSession, slot: Uint8Array | null): boolean;
}
