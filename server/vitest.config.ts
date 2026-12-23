import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { quintTraces, type Step } from "./scripts/quint-traces.ts";

// What distinguishes two steps of ViewerSlots for the replay: the action, the
// attempt or viewer, how many viewers user 1 has, and whether the viewer to
// be replaced is still there.
function viewerSlotsKind(step: Step, before: Step): string {
  const live = (before.state.live as [number, boolean][]).filter(([, l]) => l).map(([v]) => v);
  const users = new Map(before.state.vuser as [number, number][]);
  const mine = live.filter((v) => users.get(v) === 1).length;
  if (step.action === "end") return `end ${step.picks.v}`;
  if (step.action === "revokeApprover") return `revokeApprover ${mine}`;
  return `${step.action} ${step.picks.a} ${mine} ${live.includes(1)}`;
}

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            QUINT_VIEWER_SLOTS: quintTraces({
              spec: "../formal/quint/ViewerSlots.qnt",
              main: "code",
              samples: 1000,
              steps: 12,
              kind: viewerSlotsKind,
            }),
            CF_ACCESS_TEAM_DOMAIN: "ashidori-test.cloudflareaccess.com",
            CF_ACCESS_AUD: "test-aud",
            ALLOW_DEV_ADMIN: "true",
            ADMIN_DEV_TOKEN: "dev-admin-token-for-tests",
            CORS_ALLOWED_ORIGINS: "https://viewer.example",
          },
        },
      }),
    ],
    test: {
      // The viewer (web/) has its own tests, run with its own config.
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/setup.ts"],
      // On CI any test may stall for a few seconds, whatever it does (1 to 4 s
      // over its usual time, seen in unrelated files of one run); the default
      // of 5 s then fails one at random. A test that hangs still fails.
      testTimeout: 30_000,
    },
  };
});
