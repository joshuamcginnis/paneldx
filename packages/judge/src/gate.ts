import type { CheckRecord, ResultsLine, RunRecord } from "@paneldx/core";

/**
 * Regression gate: diff a candidate run against a baseline run.
 * Key = (encounterId, checkId). v0 rule: a REGRESSION is pass→fail; score drops
 * within passing are informational unless --max-drop is set. Cost is reported
 * (judge-only, see results contract), never gated on.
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
};

export type GateReport = {
  pass: boolean;
  regressions: CheckDiff[];
  improvements: CheckDiff[];
  unchanged: number;
  newChecks: string[];
  removedChecks: string[];
  /** label → { regressions, checks } for the slice-level report */
  byLabel: Record<string, Record<string, { regressions: number; checks: number }>>;
  cost: { baseline: number | null; candidate: number | null; delta: number | null };
};

function keyOf(c: CheckRecord): string {
  return `${c.encounterId}/${c.checkId}`;
}

function checkLines(lines: ResultsLine[]): CheckRecord[] {
  return lines.filter((l): l is CheckRecord => l.type === "check");
}

function runLine(lines: ResultsLine[]): RunRecord | undefined {
  return lines.find((l): l is RunRecord => l.type === "run");
}

export function diffRuns(
  baselineLines: ResultsLine[],
  candidateLines: ResultsLine[],
  opts: { maxDrop?: number } = {},
): GateReport {
  const baseline = new Map(checkLines(baselineLines).map((c) => [keyOf(c), c]));
  const candidate = new Map(checkLines(candidateLines).map((c) => [keyOf(c), c]));
  const maxDrop = opts.maxDrop;

  const regressions: CheckDiff[] = [];
  const improvements: CheckDiff[] = [];
  const newChecks: string[] = [];
  const removedChecks: string[] = [];
  let unchanged = 0;
  const byLabel: GateReport["byLabel"] = {};

  const bumpLabel = (labels: Record<string, string>, regressed: boolean): void => {
    for (const [k, v] of Object.entries(labels)) {
      (byLabel[k] ??= {})[v] ??= { regressions: 0, checks: 0 };
      const bucket = byLabel[k][v];
      bucket.checks += 1;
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
    };
    const regressed = base.pass && !cand.pass;
    const improved = !base.pass && cand.pass;
    const dropped = maxDrop !== undefined && cand.pass && diff.scoreDelta < -maxDrop;
    if (regressed || dropped) regressions.push(diff);
    else if (improved) improvements.push(diff);
    else unchanged += 1;
    bumpLabel(cand.labels, regressed || dropped === true);
  }
  for (const key of baseline.keys()) {
    if (!candidate.has(key)) removedChecks.push(key);
  }

  const baseRun = runLine(baselineLines);
  const candRun = runLine(candidateLines);
  const baseCost = baseRun?.totals.costUsd ?? null;
  const candCost = candRun?.totals.costUsd ?? null;
  return {
    pass: regressions.length === 0,
    regressions,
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

export function formatGateReport(report: GateReport): string {
  const lines: string[] = [];
  if (report.regressions.length > 0) {
    lines.push("REGRESSIONS (pass → fail):");
    for (const r of report.regressions) {
      const labelStr = Object.entries(r.labels)
        .map(([k, v]) => `${k}=${v}`)
        .join(", ");
      lines.push(
        `  ✗ ${r.key} [${labelStr}]  ${r.baseline.score.toFixed(2)}→${r.candidate.score.toFixed(2)}  ${r.detail}`,
      );
    }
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
        lines.push(`  ${k}=${v}: ${bucket.regressions}/${bucket.checks} regressed${flag}`);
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
  lines.push(report.pass ? "GATE: PASS" : "GATE: FAIL");
  return lines.join("\n");
}
