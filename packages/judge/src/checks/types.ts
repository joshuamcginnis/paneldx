import type { DeterministicKind, Facts } from "@paneldx/core";

/** Input for one deterministic check execution against one SUT output. */
export type DeterministicContext = {
  checkId: string;
  kind: DeterministicKind;
  facts: Facts;
  /** the SUT's output text (e.g. the generated clinical note) */
  output: string;
};

export type CheckResult = {
  checkId: string;
  /** 0..1; deterministic checks are usually binary (0 or 1), 0.5 = indeterminate */
  score: number;
  pass: boolean;
  /** human-readable explanation, shown in reports */
  detail: string;
};

export type DeterministicCheckFn = (ctx: DeterministicContext) => CheckResult;
