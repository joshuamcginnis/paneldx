import type { DeterministicKind } from "@paneldx/core";

import { lateralityConsistency } from "./laterality-consistency.ts";
import { medicationNotInChart } from "./medication-not-in-chart.ts";
import type { CheckResult, DeterministicContext, DeterministicCheckFn } from "./types.ts";

export * from "./types.ts";

/** Registry of deterministic check kinds (closed set; new kinds = code change, per schema contract). */
export const deterministicChecks: Record<DeterministicKind, DeterministicCheckFn> = {
  "medication-not-in-chart": medicationNotInChart,
  "laterality-consistency": lateralityConsistency,
};

export function runDeterministicCheck(ctx: DeterministicContext): CheckResult {
  return deterministicChecks[ctx.kind](ctx);
}
