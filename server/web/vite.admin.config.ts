// The admin page (admin/index.html, src/admin/), built after the viewer
// (`pnpm build`) into dist/admin/. The Worker serves it only at /admin/,
// behind the admin's sign-in (server/src/admin.ts), and its scripts only
// under /admin/assets/, outside the paths the viewer's CSP allows: a
// separate build, so that no chunk is shared with the viewer.
//
// Like the viewer: no inline scripts or styles and no data: URIs.

import { join } from "node:path";
import { defineConfig } from "vite";
import { qrcodeVendor } from "./vite.config.ts";

export default defineConfig({
  root: import.meta.dirname,
  base: "/",
  // The viewer's build copies public/ (the icon) into dist/.
  publicDir: false,
  plugins: [qrcodeVendor()],
  build: {
    outDir: "dist",
    // dist/ holds the viewer, built just before.
    emptyOutDir: false,
    assetsDir: "admin/assets",
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    sourcemap: false,
    target: "es2022",
    rolldownOptions: { input: join(import.meta.dirname, "admin/index.html") },
  },
});
