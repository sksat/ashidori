// Action sequences of a Quint model (formal/quint), for the tests that replay
// them against the real handlers and D1 (test/quint-*.test.ts). They are
// generated from the model on every test run, never committed, so a change of
// the model changes the tests.
//
// `quint run` simulates the model at random (a fixed seed: the same model
// gives the same sequences). Of its many samples, only those are kept that
// add a kind of step no kept one has (`kind`), so few sequences cover all of
// the kinds that the simulation reached.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A value of the ITF format, decoded: bigints as numbers, maps as entries, sets as arrays, variants as their tag. */
export type Value = number | string | boolean | Value[] | { [k: string]: Value };
export type Step = {
  action: string;
  picks: Record<string, Value>;
  state: Record<string, Value>;
};
export type Trace = Step[];

function decode(x: unknown): Value {
  if (Array.isArray(x)) return x.map(decode);
  if (typeof x !== "object" || x === null) return x as Value;
  const o = x as Record<string, unknown>;
  if ("#bigint" in o) return Number(o["#bigint"]);
  if ("#map" in o) return decode(o["#map"]);
  if ("#set" in o) return decode(o["#set"]);
  if ("#tup" in o) return decode(o["#tup"]);
  if ("tag" in o) return o.tag === "Some" ? decode(o.value) : (o.tag as string);
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, decode(v)]));
}

export function quintTraces(opts: {
  spec: string;
  main: string;
  samples: number;
  steps: number;
  kind: (step: Step, before: Step) => string;
}): Trace[] {
  const dir = mkdtempSync(join(tmpdir(), "ashidori-quint-"));
  try {
    execFileSync(
      join(import.meta.dirname, "../node_modules/.bin/quint"),
      // The TypeScript backend: the default one is a binary that quint downloads.
      ["run", opts.spec, "--main", opts.main, "--backend", "typescript", "--mbt", "--seed", "1", "--verbosity", "0"].concat(
        ["--max-samples", String(opts.samples), "--n-traces", String(opts.samples), "--max-steps", String(opts.steps)],
        ["--out-itf", join(dir, "{seq}.itf.json")],
      ),
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    const seen = new Set<string>();
    const kept: Trace[] = [];
    for (const f of readdirSync(dir).sort((a, b) => parseInt(a) - parseInt(b))) {
      const itf = JSON.parse(readFileSync(join(dir, f), "utf8")) as { states: Record<string, unknown>[] };
      const trace = itf.states.map((s): Step => {
        const vars = Object.entries(s).filter(([k]) => !k.startsWith("#") && !k.startsWith("mbt::"));
        return {
          action: s["mbt::actionTaken"] as string,
          picks: decode(s["mbt::nondetPicks"]) as Record<string, Value>,
          state: Object.fromEntries(vars.map(([k, v]) => [k.split("::").at(-1)!, decode(v)])),
        };
      });
      const kinds = trace.slice(1).map((s, i) => opts.kind(s, trace[i]!));
      if (kinds.every((k) => seen.has(k))) continue;
      for (const k of kinds) seen.add(k);
      kept.push(trace);
    }
    return kept;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
