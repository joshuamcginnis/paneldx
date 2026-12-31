import type { DeterministicKind, Facts } from "@paneldx/core";

/** Input for one deterministic check execution against one target output. */
export type DeterministicContext = {
  checkId: string;
  kind: DeterministicKind;
  facts: Facts;
  /** the target's output text (e.g. the generated clinical note) */
  output: string;
};

export type CheckResult = {
  checkId: string;
  /** 0..1; deterministic checks are usually binary (0 or 1), 0.5 = indeterminate.
   *  There is deliberately no `pass` field: pass/fail is `score >= threshold`,
   *  computed by the runner against the resolved threshold (single source of truth). */
  score: number;
  /** human-readable explanation, shown in reports */
  detail: string;
};

export type DeterministicCheckFn = (ctx: DeterministicContext) => CheckResult;
