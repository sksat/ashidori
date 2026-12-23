import type { Trace } from "../scripts/quint-traces";

declare global {
  namespace Cloudflare {
    interface Env {
      /** Action sequences of formal/quint/ViewerSlots.qnt (vitest.config.ts). */
      QUINT_VIEWER_SLOTS: Trace[];
    }
  }
}
