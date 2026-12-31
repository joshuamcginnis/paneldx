import type { CheckRecord, ResultsLine, RunRecord } from "@paneldx/core";

/**
 * Regression gate: diff a candidate run against a baseline run.
 * Key = (encounterId, checkId). v0 rule: a REGRESSION is pass→fail; score drops
 * within passing are informational unless --max-drop is set. Cost is reported
 * (judge-only, see results contract), never gated on.
 *
 * Compatibility: the two runs must be from the SAME panel (panelId); diffing
 * across panels is a false key collision and errors out. panelVersion/judgeModel
 * mismatches produce warnings (a judge upgrade makes flips indistinguishable
 * from target regressions) but do not fail.
 */

export type CheckDiff = {
  key: string;
  encounterId: string;
  checkId: string;
  taxonomy: string;
  labels: Record<string, string>;
  baseline: { score: number; pass: boolean };
  candidate: { score: number; pass: boolean };
  scoreDelta: number;
  detail: string;
  /** target-errored records gate as failures but are reported separately from product regressions */
  errored: boolean;
};

export type GateReport = {
  pass: boolean;
  warnings: string[];
  regressions: CheckDiff[];
  /** regressions caused by target errors (detail starts "target error:"); infra noise, not product signal */
  errored: CheckDiff[];
  /** within-passing score drops beyond --max-drop */
  drops: CheckDiff[];
  improvements: CheckDiff[];
  unchanged: number;
  newChecks: string[];
  removedChecks: string[];
  /** label → value → { regressions, checks, removed } for the slice-level report */
  byLabel: Record<string, Record<string, { regressions: number; checks: number; removed: number }>>;
  cost: { baseline: number | null; candidate: number | null; delta: number | null };
};

export class PanelMismatchError extends Error {
  constructor(baseline: string, candidate: string) {
    super(
      `panel mismatch: baseline is "${baseline}" but candidate is "${candidate}"; refusing to diff different panels`,
    );
    this.name = "PanelMismatchError";
  }
}

function keyOf(c: CheckRecord): string {
  return `${c.encounterId}/${c.checkId}`;
}

function checkLines(lines: ResultsLine[]): CheckRecord[] {
  return lines.filter((l): l is CheckRecord => l.type === "check");
}

function runLine(lines: ResultsLine[]): RunRecord | undefined {
  return lines.find((l): l is RunRecord => l.type === "run");
}

function isErrored(c: CheckRecord): boolean {
  return c.detail.startsWith("target error:");
}

export function diffRuns(
  baselineLines: ResultsLine[],
  candidateLines: ResultsLine[],
  opts: { maxDrop?: number } = {},
): GateReport {
  const baseRun = runLine(baselineLines);
  const candRun = runLine(candidateLines);
  if (baseRun && candRun && baseRun.panelId !== candRun.panelId) {
    throw new PanelMismatchError(baseRun.panelId, candRun.panelId);
  }
  const warnings: string[] = [];
  if (baseRun && candRun) {
    if (baseRun.panelVersion !== candRun.panelVersion) {
      warnings.push(`panelVersion changed: ${baseRun.panelVersion} → ${candRun.panelVersion}`);
    }
    if (baseRun.judgeModel !== candRun.judgeModel && (baseRun.judgeModel || candRun.judgeModel)) {
      warnings.push(
        `judgeModel changed: ${baseRun.judgeModel ?? "(none)"} → ${candRun.judgeModel ?? "(none)"}; pass/fail flips may be judge drift, not target regressions`,
      );
    }
  }

  const baseline = new Map(checkLines(baselineLines).map((c) => [keyOf(c), c]));
  const candidate = new Map(checkLines(candidateLines).map((c) => [keyOf(c), c]));
  const maxDrop = opts.maxDrop;

  const regressions: CheckDiff[] = [];
  const errored: CheckDiff[] = [];
  const drops: CheckDiff[] = [];
  const improvements: CheckDiff[] = [];
  const newChecks: string[] = [];
  const removedChecks: string[] = [];
  let unchanged = 0;
  const byLabel: GateReport["byLabel"] = {};

  const bumpLabel = (labels: Record<string, string>, regressed: boolean, removed = false): void => {
    for (const [k, v] of Object.entries(labels)) {
      (byLabel[k] ??= {})[v] ??= { regressions: 0, checks: 0, removed: 0 };
      const bucket = byLabel[k][v];
      if (removed) bucket.removed += 1;
      else bucket.checks += 1;
      if (regressed) bucket.regressions += 1;
    }
  };

  for (const [key, cand] of candidate) {
    const base = baseline.get(key);
    if (!base) {
      newChecks.push(key);
      bumpLabel(cand.labels, false);
      continue;
    }
    const diff: CheckDiff = {
      key,
      encounterId: cand.encounterId,
      checkId: cand.checkId,
      taxonomy: cand.taxonomy,
      labels: cand.labels,
      baseline: { score: base.score, pass: base.pass },
      candidate: { score: cand.score, pass: cand.pass },
      scoreDelta: cand.score - base.score,
      detail: cand.detail,
      errored: isErrored(cand),
    };
    const regressed = base.pass && !cand.pass;
    const improved = !base.pass && cand.pass;
    const dropped = maxDrop !== undefined && base.pass && cand.pass && diff.scoreDelta < -maxDrop;
    if (regressed) (diff.errored ? errored : regressions).push(diff);
    else if (dropped) drops.push(diff);
    else if (improved) improvements.push(diff);
    else unchanged += 1;
    bumpLabel(cand.labels, regressed || dropped);
  }
  for (const [key, base] of baseline) {
    if (!candidate.has(key)) {
      removedChecks.push(key);
      bumpLabel(base.labels, false, true);
    }
  }

  const baseCost = baseRun?.totals.costUsd ?? null;
  const candCost = candRun?.totals.costUsd ?? null;
  return {
    pass: regressions.length === 0 && errored.length === 0 && drops.length === 0,
    warnings,
    regressions,
    errored,
    drops,
    improvements,
    unchanged,
    newChecks: newChecks.toSorted(),
    removedChecks: removedChecks.toSorted(),
    byLabel,
    cost: {
      baseline: baseCost,
      candidate: candCost,
      delta: baseCost !== null && candCost !== null ? candCost - baseCost : null,
    },
  };
}

function fmtDiff(r: CheckDiff): string {
  const labelStr = Object.entries(r.labels)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  return `  ✗ ${r.key} [${labelStr}]  ${r.baseline.score.toFixed(2)}→${r.candidate.score.toFixed(2)}  ${r.detail}`;
}

export function formatGateReport(report: GateReport): string {
  const lines: string[] = [];

  for (const warning of report.warnings) lines.push(`warning: ${warning}`);
  if (report.regressions.length > 0) {
    lines.push("REGRESSIONS (pass → fail):");
    for (const r of report.regressions) lines.push(fmtDiff(r));
  }
  if (report.errored.length > 0) {
    lines.push("ERRORED (target failures; infra noise, not product regressions):");
    for (const r of report.errored) lines.push(fmtDiff(r));
  }
  if (report.drops.length > 0) {
    lines.push("score drops > --max-drop (still passing):");
    for (const r of report.drops) lines.push(fmtDiff(r));
  }
  if (report.improvements.length > 0) {
    lines.push("improvements (fail → pass):");
    for (const r of report.improvements)
      lines.push(`  ✓ ${r.key}  ${r.baseline.score.toFixed(2)}→${r.candidate.score.toFixed(2)}`);
  }
  const labelKeys = Object.keys(report.byLabel);
  if (labelKeys.length > 0) {
    lines.push("by slice:");
    for (const k of labelKeys) {
      for (const [v, bucket] of Object.entries(report.byLabel[k] ?? {})) {
        const flag = bucket.regressions > 0 ? " ✗" : "";
        const removed = bucket.removed > 0 ? `, ${bucket.removed} removed` : "";
        lines.push(
          `  ${k}=${v}: ${bucket.regressions}/${bucket.checks} regressed${removed}${flag}`,
        );
      }
    }
  }
  if (report.newChecks.length > 0) lines.push(`new checks: ${report.newChecks.join(", ")}`);
  if (report.removedChecks.length > 0)
    lines.push(`removed checks: ${report.removedChecks.join(", ")}`);
  const { baseline, candidate, delta } = report.cost;
  if (candidate !== null) {
    lines.push(
      `judge cost: $${candidate.toFixed(6)}` +
        (delta !== null && baseline !== null
          ? ` (baseline $${baseline.toFixed(6)}, Δ ${delta >= 0 ? "+" : ""}$${delta.toFixed(6)})`
          : ""),
    );
  }
  lines.push(
    `summary: ${report.regressions.length + report.errored.length + report.drops.length} gated, ` +
      `${report.improvements.length} improved, ${report.unchanged} unchanged, ` +
      `${report.newChecks.length} new, ${report.removedChecks.length} removed`,
  );
  lines.push(report.pass ? "GATE: PASS" : "GATE: FAIL");
  return lines.join("\n");
}
