import { describe, expect, it } from "vitest";

import { parseJsonl, toJsonl, type CheckRecord, type RunRecord } from "./results.ts";

const RUN: RunRecord = {
  type: "run",
  runId: "r1",
  panelId: "p",
  panelVersion: "0.1.0",
  target: "http://x",
  ts: "2026-12-30T00:00:00Z",
  durationMs: 42,
  totals: { encounters: 1, checks: 1, passed: 1, failed: 0, errors: 0, costUsd: 0.001 },
};

const CHECK: CheckRecord = {
  type: "check",
  runId: "r1",
  panelId: "p",
  panelVersion: "0.1.0",
  encounterId: "e1",
  checkId: "c1",
  checkType: "deterministic",
  taxonomy: "hallucination",
  score: 1,
  threshold: 1,
  pass: true,
  detail: "ok",
  labels: { specialty: "orthopedics" },
  ts: "2026-12-30T00:00:00Z",
};

describe("toJsonl / parseJsonl", () => {
  it("round-trips a run file", () => {
    const lines = parseJsonl(toJsonl([RUN, CHECK]));
    expect(lines).toEqual([RUN, CHECK]);
  });

  it("toJsonl([]) is an empty string (no phantom newline)", () => {
    expect(toJsonl([])).toBe("");
  });

  it("reports bad JSON with a 1-based line number", () => {
    expect(() => parseJsonl(`${JSON.stringify(RUN)}\nnot json\n`)).toThrow("line 2");
  });

  it("rejects schema-invalid lines with a line number", () => {
    expect(() => parseJsonl(`${JSON.stringify(RUN)}\n{"type":"check"}\n`)).toThrow("line 2");
  });

  it("enforces structure: check before header, multiple headers", () => {
    expect(() => parseJsonl(toJsonl([CHECK, RUN]))).toThrow("before run header");
    expect(() => parseJsonl(toJsonl([RUN, RUN]))).toThrow("first line");
    expect(() => parseJsonl(JSON.stringify(CHECK))).toThrow("before run header");
  });

  it("rejects duplicate (encounterId, checkId) records", () => {
    expect(() => parseJsonl(toJsonl([RUN, CHECK, CHECK]))).toThrow("duplicate check record");
  });

  it("parses an empty file to an empty list", () => {
    expect(parseJsonl("")).toEqual([]);
  });

  it("accepts a legacy run header with 'sut' and maps it to 'target'", () => {
    const { target, ...rest } = RUN;
    const legacy = JSON.stringify({ ...rest, sut: target });
    expect(parseJsonl(legacy)).toEqual([RUN]);
  });
});
