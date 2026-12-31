import type { ResultsLine, RunRecord, ValidatedPanel } from "@paneldx/core";

import { diffRuns } from "./gate.ts";
import { runPanel, type RunOutput } from "./runner.ts";
import type { LlmClient } from "./types.ts";

/**
 * Mutation suite + stability runs: the tool's own efficacy measurement.
 *
 * Mutation: run the panel against N deliberately degraded targets and check the
 * gate CATCHES each one. Statuses are honest about sensitivity:
 *   caught:   the gate failed (pass→fail flip or target error)
 *   degraded: no flip, but a passing check's score DROPPED (maxDrop: 0)
 *   survived: no measurable effect at all
 *   skipped:  the mutant couldn't run (e.g. mode inapplicable)
 * Stability: run the UNDEGRADED target K times, count false gate failures.
 * diffRuns warnings (panelVersion/judgeModel drift) are COLLECTED AND PRINTED;
 * silently comparing against a foreign-judge baseline makes both metrics garbage.
 */

export const DEFAULT_MODES = [
  "laterality",
  "escalation",
  "medication",
  "prompt",
  "context",
  "canned-bad",
] as const;

export type TargetHandle = {
  url: string;
  stop: () => Promise<void>;
};

export type MutateOptions = {
  panel: ValidatedPanel;
  baseline: ResultsLine[];
  llm: { client: LlmClient; model: string; temperature?: number | undefined };
  spawnTarget: (mode: string | null, port: number) => Promise<TargetHandle>;
  modes?: string[];
  stabilityRuns?: number;
  portBase?: number;
  now?: () => Date;
};

export type MutantStatus = "caught" | "degraded" | "survived" | "skipped";

export type MutantResult = {
  mode: string;
  status: MutantStatus;
  regressions: string[];
  drops: string[];
  warnings: string[];
  costUsd: number | null;
};

export type MutationReport = {
  mutants: MutantResult[];
  caught: number;
  degraded: number;
  total: number;
  /** caught / total (gate-fail detection); degraded is reported separately, never folded in */
  detectionRate: number;
  stability: {
    runs: number;
    falseFailures: number;
    falseFailureRate: number;
  };
  /** total judge spend; null unless EVERY run was priced (never a partial sum presented as total) */
  costUsd: number | null;
  warnings: string[];
};

function linesOf(out: RunOutput): ResultsLine[] {
  return [out.run, ...out.checks];
}

export async function runMutationSuite(opts: MutateOptions): Promise<MutationReport> {
  const modes = opts.modes ?? [...DEFAULT_MODES];
  const stabilityRuns = opts.stabilityRuns ?? 5;
  const portBase = opts.portBase ?? 8900;
  const runOne = (targetUrl: string): Promise<RunOutput> =>
    runPanel(opts.panel, {
      targetUrl,
      llm: opts.llm,
      ...(opts.now !== undefined ? { now: opts.now } : {}),
    });

  const runs: (RunRecord | null)[] = [];
  const mutants: MutantResult[] = [];
  const warnings = new Set<string>();

  for (const [i, mode] of modes.entries()) {
    const target = await opts.spawnTarget(mode, portBase + i);
    try {
      let candidate: RunOutput;
      try {
        candidate = await runOne(target.url);
      } catch (e) {
        mutants.push({
          mode,
          status: "skipped",
          regressions: [],
          drops: [],
          warnings: [`${mode}: skipped; ${e instanceof Error ? e.message : String(e)}`],
          costUsd: null,
        });
        runs.push(null);
        continue;
      }
      runs.push(candidate.run);
      // maxDrop: 0; the suite is MORE sensitive than the CI gate: any within-passing drop counts
      const report = diffRuns(opts.baseline, linesOf(candidate), { maxDrop: 0 });
      for (const w of report.warnings) warnings.add(w);
      const gated = report.regressions.length > 0 || report.errored.length > 0;
      const dropped = report.drops.length > 0;
      mutants.push({
        mode,
        status: gated ? "caught" : dropped ? "degraded" : "survived",
        regressions: [...report.regressions, ...report.errored].map((r) => r.key),
        drops: report.drops.map((r) => r.key),
        warnings: report.warnings,
        costUsd: candidate.run.totals.costUsd,
      });
    } finally {
      await target.stop();
    }
  }

  let falseFailures = 0;
  for (let k = 0; k < stabilityRuns; k++) {
    const target = await opts.spawnTarget(null, portBase + modes.length + k);
    try {
      const candidate = await runOne(target.url);
      runs.push(candidate.run);
      const report = diffRuns(opts.baseline, linesOf(candidate));
      for (const w of report.warnings) warnings.add(w);
      if (!report.pass) falseFailures += 1;
    } finally {
      await target.stop();
    }
  }

  const pricedRuns = runs.filter((r): r is RunRecord => r !== null && r.totals.costUsd !== null);
  const allPriced = runs.every((r) => r !== null && r.totals.costUsd !== null);
  const caught = mutants.filter((m) => m.status === "caught").length;
  const degraded = mutants.filter((m) => m.status === "degraded").length;
  return {
    mutants,
    caught,
    degraded,
    total: mutants.length,
    detectionRate: mutants.length > 0 ? caught / mutants.length : 0,
    stability: {
      runs: stabilityRuns,
      falseFailures,
      falseFailureRate: stabilityRuns > 0 ? falseFailures / stabilityRuns : 0,
    },
    costUsd:
      allPriced && runs.length > 0
        ? pricedRuns.reduce((a, r) => a + (r.totals.costUsd ?? 0), 0)
        : null,
    warnings: [...warnings],
  };
}

export function formatMutationReport(report: MutationReport): string {
  const lines: string[] = ["mutation suite:"];
  for (const m of report.mutants) {
    const mark =
      m.status === "caught"
        ? "✓ caught"
        : m.status === "degraded"
          ? "~ degraded"
          : m.status === "skipped"
            ? "- skipped"
            : "✗ SURVIVED";
    const detail =
      [...m.regressions, ...m.drops].length > 0
        ? ` (${[...m.regressions, ...m.drops].join(", ")})`
        : "";
    lines.push(`  ${mark}  ${m.mode}${detail}`);
  }
  lines.push(
    `detection rate: ${report.caught}/${report.total} caught (${(report.detectionRate * 100).toFixed(0)}%)` +
      (report.degraded > 0 ? `, +${report.degraded} degraded (score drops, still passing)` : ""),
  );
  const caveat =
    report.stability.runs < 20 ? `; n=${report.stability.runs}, too small to bound` : "";
  lines.push(
    `stability: ${report.stability.falseFailures}/${report.stability.runs} false failures (${(report.stability.falseFailureRate * 100).toFixed(0)}%${caveat})`,
  );
  if (report.costUsd !== null) lines.push(`suite judge cost: $${report.costUsd.toFixed(6)}`);
  for (const w of report.warnings) lines.push(`warning: ${w}`);
  return lines.join("\n");
}
