import type { CheckRecord, RunRecord } from "@paneldx/core";
import { describe, expect, it } from "vitest";

import { diffRuns, formatGateReport, PanelMismatchError } from "./gate.ts";

function run(costUsd: number | null = 0.001, overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    type: "run",
    runId: "r",
    panelId: "p",
    panelVersion: "0.1.0",
    target: "s",
    ts: "t",
    durationMs: 1,
    totals: { encounters: 1, checks: 1, passed: 1, failed: 0, errors: 0, costUsd },
    ...overrides,
  };
}

function check(overrides: Partial<CheckRecord> = {}): CheckRecord {
  return {
    type: "check",
    runId: "r",
    panelId: "p",
    panelVersion: "0.1.0",
    encounterId: "enc-0001",
    checkId: "c1",
    checkType: "deterministic",
    taxonomy: "hallucination",
    score: 1,
    threshold: 1,
    pass: true,
    detail: "ok",
    labels: { specialty: "orthopedics", language: "en" },
    ts: "t",
    ...overrides,
  };
}

describe("diffRuns", () => {
  it("pass→fail is a regression; gate fails", () => {
    const report = diffRuns(
      [run(), check()],
      [run(), check({ score: 0, pass: false, detail: "broke" })],
    );
    expect(report.pass).toBe(false);
    expect(report.regressions).toHaveLength(1);
    expect(report.regressions[0]).toMatchObject({ key: "enc-0001/c1", scoreDelta: -1 });
    expect(report.byLabel["specialty"]?.["orthopedics"]).toEqual({
      regressions: 1,
      checks: 1,
      removed: 0,
    });
  });

  it("fail→pass is an improvement; gate passes", () => {
    const report = diffRuns([run(), check({ score: 0, pass: false })], [run(), check()]);
    expect(report.pass).toBe(true);
    expect(report.improvements).toHaveLength(1);
  });

  it("score drop within passing gates only with --max-drop, and requires both passing", () => {
    const base = [run(), check({ score: 1 })];
    const cand = [run(), check({ score: 0.85 })];
    expect(diffRuns(base, cand).pass).toBe(true);
    expect(diffRuns(base, cand, { maxDrop: 0.1 }).drops).toHaveLength(1);
    expect(diffRuns(base, cand, { maxDrop: 0.1 }).pass).toBe(false);

    // threshold changed between runs: fail→pass is an improvement, NOT a drop
    const improved = diffRuns(
      [run(), check({ score: 0.9, threshold: 1.0, pass: false })],
      [run(), check({ score: 0.8, threshold: 0.7, pass: true })],
      { maxDrop: 0.05 },
    );
    expect(improved.drops).toHaveLength(0);
    expect(improved.improvements).toHaveLength(1);
    expect(improved.pass).toBe(true);
  });

  it("target-errored records gate as failures but report separately", () => {
    const report = diffRuns(
      [run(), check()],
      [run(), check({ score: 0, pass: false, detail: "target error: 500 boom" })],
    );
    expect(report.pass).toBe(false);
    expect(report.regressions).toHaveLength(0);
    expect(report.errored).toHaveLength(1);
  });

  it("throws PanelMismatchError when panelId differs; warns on version/judgeModel changes", () => {
    expect(() =>
      diffRuns([run(0.001, { panelId: "a" }), check()], [run(0.001, { panelId: "b" }), check()]),
    ).toThrow(PanelMismatchError);

    const report = diffRuns(
      [run(0.001, { panelVersion: "0.1.0", judgeModel: "j1" }), check()],
      [run(0.001, { panelVersion: "0.2.0", judgeModel: "j2" }), check()],
    );
    expect(report.warnings).toHaveLength(2);
    expect(report.warnings[1]).toContain("judgeModel changed");
  });

  it("new and removed checks are reported; removals annotated per slice", () => {
    const report = diffRuns([run(), check()], [run(), check({ checkId: "c2" })]);
    expect(report.removedChecks).toEqual(["enc-0001/c1"]);
    expect(report.newChecks).toEqual(["enc-0001/c2"]);
    expect(report.byLabel["specialty"]?.["orthopedics"]).toEqual({
      regressions: 0,
      checks: 1,
      removed: 1,
    });
    expect(report.pass).toBe(true);
  });

  it("computes cost delta when both runs are priced; null otherwise", () => {
    expect(diffRuns([run(0.001), check()], [run(0.0025), check()]).cost.delta).toBeCloseTo(0.0015);
    expect(diffRuns([run(null), check()], [run(0.002), check()]).cost.delta).toBeNull();
  });
});

describe("formatGateReport", () => {
  it("renders sections, slices, summary, cost, verdict", () => {
    const report = diffRuns(
      [run(0.001, { judgeModel: "j1" }), check()],
      [run(0.002, { judgeModel: "j2" }), check({ score: 0, pass: false, detail: "broke" })],
    );
    const out = formatGateReport(report);
    expect(out).toContain("warning: judgeModel changed");
    expect(out).toContain("REGRESSIONS (pass → fail):");
    expect(out).toContain("enc-0001/c1");
    expect(out).toContain("specialty=orthopedics: 1/1 regressed ✗");
    expect(out).toContain("summary: 1 gated, 0 improved, 0 unchanged, 0 new, 0 removed");
    expect(out).toContain("judge cost: $0.002000");
    expect(out).toContain("GATE: FAIL");
  });

  it("renders drops under their own header (not pass→fail)", () => {
    const report = diffRuns([run(), check({ score: 1 })], [run(), check({ score: 0.8 })], {
      maxDrop: 0.1,
    });
    const out = formatGateReport(report);
    expect(out).toContain("score drops > --max-drop (still passing):");
    expect(out).not.toContain("REGRESSIONS (pass → fail):");
  });

  it("renders target errors under their own header", () => {
    const report = diffRuns(
      [run(), check()],
      [run(), check({ score: 0, pass: false, detail: "target error: 500" })],
    );
    expect(formatGateReport(report)).toContain("ERRORED (target failures");
  });

  it("renders a passing gate", () => {
    expect(formatGateReport(diffRuns([run(), check()], [run(), check()]))).toContain("GATE: PASS");
  });
});
