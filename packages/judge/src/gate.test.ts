import type { CheckRecord, RunRecord } from "@paneldx/core";
import { describe, expect, it } from "vitest";

import { diffRuns, formatGateReport } from "./gate.ts";

function run(costUsd: number | null = 0.001): RunRecord {
  return {
    type: "run",
    runId: "r",
    panelId: "p",
    panelVersion: "0.1.0",
    sut: "s",
    ts: "t",
    durationMs: 1,
    totals: { encounters: 1, checks: 1, passed: 1, failed: 0, errors: 0, costUsd },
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
    expect(report.byLabel["specialty"]?.["orthopedics"]).toEqual({ regressions: 1, checks: 1 });
    expect(report.byLabel["language"]?.["en"]).toEqual({ regressions: 1, checks: 1 });
  });

  it("fail→pass is an improvement; gate passes", () => {
    const report = diffRuns([run(), check({ score: 0, pass: false })], [run(), check()]);
    expect(report.pass).toBe(true);
    expect(report.improvements).toHaveLength(1);
    expect(report.regressions).toHaveLength(0);
  });

  it("score drop within passing is informational unless --max-drop is set", () => {
    const base = [run(), check({ score: 1 })];
    const cand = [run(), check({ score: 0.85 })];
    expect(diffRuns(base, cand).pass).toBe(true);
    const strict = diffRuns(base, cand, { maxDrop: 0.1 });
    expect(strict.pass).toBe(false);
    expect(strict.regressions).toHaveLength(1);
  });

  it("new and removed checks are reported, not gated", () => {
    const report = diffRuns([run(), check()], [run(), check({ checkId: "c2" })]);
    expect(report.removedChecks).toEqual(["enc-0001/c1"]);
    expect(report.newChecks).toEqual(["enc-0001/c2"]);
    expect(report.pass).toBe(true);
  });

  it("computes cost delta when both runs are priced", () => {
    const report = diffRuns([run(0.001), check()], [run(0.0025), check()]);
    expect(report.cost.delta).toBeCloseTo(0.0015);
  });

  it("cost delta is null when either run is unpriced", () => {
    const report = diffRuns([run(null), check()], [run(0.002), check()]);
    expect(report.cost.delta).toBeNull();
  });
});

describe("formatGateReport", () => {
  it("renders regressions, slices, cost, and the verdict", () => {
    const report = diffRuns(
      [run(0.001), check()],
      [run(0.002), check({ score: 0, pass: false, detail: "broke" })],
    );
    const out = formatGateReport(report);
    expect(out).toContain("REGRESSIONS");
    expect(out).toContain("enc-0001/c1");
    expect(out).toContain("specialty=orthopedics: 1/1 regressed ✗");
    expect(out).toContain("judge cost: $0.002000");
    expect(out).toContain("GATE: FAIL");
  });

  it("renders a passing gate", () => {
    const out = formatGateReport(diffRuns([run(), check()], [run(), check()]));
    expect(out).toContain("GATE: PASS");
  });
});
