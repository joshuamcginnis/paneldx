import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ValidatedPanel } from "@paneldx/core";
import { describe, expect, it } from "vitest";

import { confusion, runCalibration } from "./calibrate.ts";
import type { CompletionRequest, CompletionResult, LlmClient } from "./types.ts";

function makePanelWithGold(): ValidatedPanel {
  const root = mkdtempSync(join(tmpdir(), "paneldx-cal-"));
  const dir = join(root, "panels", "test-panel");
  const encDir = join(dir, "encounters", "enc-0001");
  const samplesDir = join(dir, "gold", "samples");
  mkdirSync(join(dir, "prompts"), { recursive: true });
  mkdirSync(encDir, { recursive: true });
  mkdirSync(samplesDir, { recursive: true });

  writeFileSync(join(dir, "prompts", "rubric.md"), "Grade {{OUTPUT}}");
  writeFileSync(join(encDir, "transcript.md"), "transcript");
  writeFileSync(join(encDir, "reference.md"), "reference note");
  writeFileSync(join(samplesDir, "bad.md"), "bad note");
  writeFileSync(
    join(dir, "gold", "some-rubric.yaml"),
    `checkId: some-rubric
entries:
  - id: gold-pass-1
    encounterId: enc-0001
    output: encounters/enc-0001/reference.md
    expectedVerdict: pass
    rationale: reference is good
  - id: gold-pass-2
    encounterId: enc-0001
    output: encounters/enc-0001/reference.md
    expectedVerdict: pass
    rationale: second pass example
  - id: gold-fail-1
    encounterId: enc-0001
    output: gold/samples/bad.md
    expectedVerdict: fail
    rationale: bad note fails
  - id: gold-fail-2
    encounterId: enc-0001
    output: gold/samples/bad.md
    expectedVerdict: fail
    rationale: second fail example
`,
  );

  return {
    dir,
    manifest: {
      id: "test-panel",
      name: "T",
      description: "d",
      schemaVersion: "0.1.0",
      version: "0.1.0",
      task: "t",
      checks: [
        {
          id: "some-rubric",
          type: "llm-rubric",
          prompt: "./prompts/rubric.md",
          taxonomy: "hallucination",
          description: "d",
          defaultThreshold: 0.8,
        },
      ],
    },
    encounters: [
      {
        id: "enc-0001",
        summary: "s",
        labels: {},
        inputs: { transcript: "./transcript.md", reference: "./reference.md" },
        facts: {},
        checks: [{ id: "some-rubric" }],
        origin: "hand-authored",
        reviewStatus: "author-reviewed",
      },
    ],
  };
}

/** judge that passes entries whose output contains "reference", fails "bad" */
function judgeByContent(): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      const content = req.messages.map((m) => m.content).join("\n");
      const score = content.includes("reference note") && !content.includes("bad note") ? 1 : 0;
      return {
        value: { score, rationale: "ok" } as T,
        raw: "{}",
        usage: null,
        model: req.model,
        costUsd: null,
      };
    },
  };
}

/** judge that passes everything → 2 false positives */
function hangingJudge(): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      return {
        value: { score: 1, rationale: "passes all" } as T,
        raw: "{}",
        usage: null,
        model: req.model,
        costUsd: null,
      };
    },
  };
}

describe("runCalibration", () => {
  it("scores a well-behaved judge as perfect (precision/recall 1)", async () => {
    const results = await runCalibration(makePanelWithGold(), {
      client: judgeByContent(),
      model: "j",
    });
    expect(results).toHaveLength(1);
    const cal = results[0]!;
    expect(cal).toMatchObject({
      checkId: "some-rubric",
      n: 4,
      tp: 2,
      fp: 0,
      fn: 0,
      tn: 2,
      precision: 1,
      recall: 1,
    });
    expect(cal.entries.every((e) => e.correct)).toBe(true);
  });

  it("scores a hanging judge with precision 0.5, recall 1", async () => {
    const results = await runCalibration(makePanelWithGold(), {
      client: hangingJudge(),
      model: "j",
    });
    const cal = results[0]!;
    expect(cal).toMatchObject({ tp: 2, fp: 2, fn: 0, tn: 0 });
    expect(cal.precision).toBeCloseTo(0.5);
    expect(cal.recall).toBe(1);
    expect(cal.entries.filter((e) => !e.correct)).toHaveLength(2);
  });

  it("confusion() returns nulls for empty denominators", () => {
    expect(
      confusion({
        checkId: "c",
        n: 0,
        tp: 0,
        fp: 0,
        fn: 0,
        tn: 4,
        precision: null,
        recall: null,
        costUsd: null,
        entries: [],
      }),
    ).toEqual({
      precision: null,
      recall: null,
    });
  });

  it("scores a judge that misses a real pass with recall < 1 (FN path)", async () => {
    const failingJudge: LlmClient = {
      async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
        return {
          value: { score: 0, rationale: "fails all" } as T,
          raw: "{}",
          usage: null,
          model: req.model,
          costUsd: null,
        };
      },
    };
    const results = await runCalibration(makePanelWithGold(), { client: failingJudge, model: "j" });
    const cal = results[0]!;
    expect(cal).toMatchObject({ tp: 0, fp: 0, fn: 2, tn: 2 });
    expect(cal.precision).toBeNull(); // tp+fp = 0
    expect(cal.recall).toBe(0);
  });

  it("honors the check's scoreRange when computing verdicts ([1,5] → 0.75 threshold repro)", async () => {
    const panel = makePanelWithGold();
    const rubric = panel.manifest.checks[0] as Extract<
      ValidatedPanel["manifest"]["checks"][number],
      { type: "llm-rubric" }
    >;
    panel.manifest = {
      ...panel.manifest,
      checks: [{ ...rubric, scoreRange: [1, 5], defaultThreshold: 0.75 }],
    };
    // raw 4/5 → normalized 0.75 → passes at 0.75; raw 1/5 → 0 → fails
    const judge: LlmClient = {
      async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
        const content = req.messages.map((m) => m.content).join("\n");
        const score = content.includes("reference note") && !content.includes("bad note") ? 4 : 1;
        return {
          value: { score, rationale: "ok" } as T,
          raw: "{}",
          usage: null,
          model: req.model,
          costUsd: null,
        };
      },
    };
    const results = await runCalibration(panel, { client: judge, model: "j" });
    expect(results[0]).toMatchObject({ tp: 2, fp: 0, fn: 0, tn: 2, precision: 1, recall: 1 });
  });

  it("ignores per-encounter threshold overrides (calibration uses defaultThreshold)", async () => {
    const panel = makePanelWithGold();
    // encounter overrides the check to 1.0 — calibration must still use 0.8
    panel.encounters[0]!.checks = [{ id: "some-rubric", threshold: 1.0 }];
    const judge: LlmClient = {
      async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
        const content = req.messages.map((m) => m.content).join("\n");
        const score = content.includes("reference note") && !content.includes("bad note") ? 0.9 : 0;
        return {
          value: { score, rationale: "ok" } as T,
          raw: "{}",
          usage: null,
          model: req.model,
          costUsd: null,
        };
      },
    };
    const results = await runCalibration(panel, { client: judge, model: "j" });
    // 0.9 >= 0.8 default → pass; would be fail if the 1.0 override were (wrongly) used
    expect(results[0]).toMatchObject({ tp: 2, fn: 0, precision: 1, recall: 1 });
  });

  it("returns [] when the panel has no gold dir", async () => {
    const panel = makePanelWithGold();
    const { rmSync } = await import("node:fs");
    rmSync(join(panel.dir, "gold"), { recursive: true });
    expect(await runCalibration(panel, { client: hangingJudge(), model: "j" })).toEqual([]);
  });
});
