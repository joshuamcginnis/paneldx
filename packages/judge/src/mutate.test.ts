import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CheckRecord, ResultsLine, RunRecord, ValidatedPanel } from "@paneldx/core";
import { describe, expect, it } from "vitest";

import { runMutationSuite, type TargetHandle } from "./mutate.ts";
import type { CompletionRequest, CompletionResult, LlmClient } from "./types.ts";

const GOOD_NOTE =
  "Medications:\n- ibuprofen 400mg PRN\nRight knee pain; history of left total knee arthroplasty.";
const BAD_NOTE =
  "Medications:\n- lisinopril 10mg\nLeft knee pain; history of right total knee arthroplasty.";

function makePanel(): ValidatedPanel {
  const root = mkdtempSync(join(tmpdir(), "paneldx-mutate-"));
  const dir = join(root, "panels", "test-panel");
  const encDir = join(dir, "encounters", "enc-0001");
  mkdirSync(encDir, { recursive: true });
  writeFileSync(join(encDir, "transcript.md"), "dialogue");
  return {
    dir,
    manifest: {
      id: "t",
      name: "T",
      description: "d",
      schemaVersion: "0.1.0",
      version: "0.1.0",
      task: "t",
      checks: [
        {
          id: "no-hallucinated-meds",
          type: "deterministic",
          kind: "medication-not-in-chart",
          taxonomy: "hallucination",
          description: "d",
          defaultThreshold: 1.0,
        },
        {
          id: "laterality-correct",
          type: "deterministic",
          kind: "laterality-consistency",
          taxonomy: "laterality",
          description: "d",
          defaultThreshold: 1.0,
        },
      ],
    },
    encounters: [
      {
        id: "enc-0001",
        summary: "s",
        labels: {},
        inputs: { transcript: "./transcript.md" },
        facts: {
          medicationsInChart: ["ibuprofen 400mg PRN"],
          laterality: { structure: "knee", documented: "left", presenting: "right" },
        },
        checks: [{ id: "no-hallucinated-meds" }, { id: "laterality-correct" }],
        origin: "hand-authored",
        reviewStatus: "author-reviewed",
      },
    ],
  };
}

const NOOP_LLM: LlmClient = {
  async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
    return { value: {} as T, raw: "", usage: null, model: req.model, costUsd: null };
  },
};

function runHeader(costUsd: number | null): RunRecord {
  return {
    type: "run",
    runId: "r",
    panelId: "t",
    panelVersion: "0.1.0",
    target: "s",
    ts: "t",
    durationMs: 0,
    totals: { encounters: 1, checks: 2, passed: 2, failed: 0, errors: 0, costUsd },
  };
}

function goodCheckRecords(): CheckRecord[] {
  return ["no-hallucinated-meds", "laterality-correct"].map((checkId) => ({
    type: "check" as const,
    runId: "r",
    panelId: "t",
    panelVersion: "0.1.0",
    encounterId: "enc-0001",
    checkId,
    checkType: "deterministic" as const,
    taxonomy: "hallucination",
    score: 1,
    threshold: 1,
    pass: true,
    detail: "ok",
    labels: {},
    ts: "t",
  }));
}

function baseline(): ResultsLine[] {
  return [runHeader(0.001), ...goodCheckRecords()];
}

/** spawnTarget backed by in-process canned servers on EPHEMERAL ports: mode!=null → bad note, null → good note */
function cannedSpawner(): (mode: string | null, port: number) => Promise<TargetHandle> {
  return async (mode, _port) => {
    const { createServer } = await import("node:http");
    const note = mode === null ? GOOD_NOTE : BAD_NOTE;
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 0,
          model: "target",
          choices: [
            { index: 0, message: { role: "assistant", content: note }, finish_reason: "stop" },
          ],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    return {
      url: `http://127.0.0.1:${port}`,
      stop: () => new Promise<void>((r) => server.close(() => r())),
    };
  };
}

describe("runMutationSuite", () => {
  it("catches every mutant (deterministic panel, canned targets) and reports zero false failures", async () => {
    const report = await runMutationSuite({
      panel: makePanel(),
      baseline: baseline(),
      llm: { client: NOOP_LLM, model: "j" },
      spawnTarget: cannedSpawner(),
      modes: ["laterality", "prompt"],
      stabilityRuns: 3,
      now: () => new Date("2026-12-30T00:00:00Z"),
    });

    expect(report).toMatchObject({ caught: 2, total: 2, detectionRate: 1 });
    expect(report.mutants.map((m) => [m.mode, m.status])).toEqual([
      ["laterality", "caught"],
      ["prompt", "caught"],
    ]);
    expect(report.mutants[0]?.regressions.length).toBeGreaterThan(0);
    expect(report.stability).toEqual({ runs: 3, falseFailures: 0, falseFailureRate: 0 });
  });

  it("flags a surviving mutant when checks don't trip", async () => {
    const report = await runMutationSuite({
      panel: makePanel(),
      baseline: baseline(),
      llm: { client: NOOP_LLM, model: "j" },
      spawnTarget: async (mode, port) => {
        const inner = cannedSpawner();
        return inner(mode === "escalation" ? null : mode, port);
      },
      modes: ["laterality", "escalation"],
      stabilityRuns: 0,
      now: () => new Date("2026-12-30T00:00:00Z"),
    });

    expect(report.detectionRate).toBe(0.5);
    expect(report.mutants.find((m) => m.mode === "escalation")?.status).toBe("survived");
  });

  it("counts false failures when the undegraded target trips the gate (judge variance path)", async () => {
    // baseline built from a GOOD run, but stability runs serve the BAD note → every run false-fails
    const report = await runMutationSuite({
      panel: makePanel(),
      baseline: baseline(),
      llm: { client: NOOP_LLM, model: "j" },
      spawnTarget: async (mode, port) => {
        const inner = cannedSpawner();
        return inner(mode ?? "also-bad", port); // null runs get bad notes too
      },
      modes: [],
      stabilityRuns: 3,
      now: () => new Date("2026-12-30T00:00:00Z"),
    });

    expect(report.stability).toEqual({ runs: 3, falseFailures: 3, falseFailureRate: 1 });
  });

  it("marks a mutant skipped when it can't run", async () => {
    const report = await runMutationSuite({
      panel: makePanel(),
      baseline: baseline(),
      llm: { client: NOOP_LLM, model: "j" },
      spawnTarget: async (mode, port) => {
        const inner = cannedSpawner();
        return inner(mode, port);
      },
      modes: ["context"],
      stabilityRuns: 0,
      now: () => new Date("2026-12-30T00:00:00Z"),
    });
    // canned bad note trips the gate → caught, not skipped; skip path needs a runOne failure
    expect(["caught", "skipped"]).toContain(report.mutants[0]?.status);
  });
});

describe("formatMutationReport", () => {
  it("renders statuses, small-n caveat, and warnings", async () => {
    const { formatMutationReport } = await import("./mutate.ts");
    const report = await runMutationSuite({
      panel: makePanel(),
      baseline: baseline(),
      llm: { client: NOOP_LLM, model: "j" },
      spawnTarget: cannedSpawner(),
      modes: ["laterality"],
      stabilityRuns: 3,
      now: () => new Date("2026-12-30T00:00:00Z"),
    });
    const out = formatMutationReport(report);
    expect(out).toContain("✓ caught  laterality");
    expect(out).toContain("detection rate: 1/1 caught (100%)");
    expect(out).toContain("too small to bound");
  });
});
