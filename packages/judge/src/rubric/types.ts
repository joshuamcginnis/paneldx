import type { CheckResult } from "../checks/types.ts";
import type { Usage } from "../types.ts";

/** Input for one llm-rubric check execution against one SUT output. */
export type RubricContext = {
  checkId: string;
  /** judge prompt file content; may contain {{VAR}} placeholders */
  promptTemplate: string;
  /** values substituted into {{VAR}} placeholders (e.g. TRANSCRIPT, FACTS, OUTPUT) */
  vars: Record<string, string>;
  /** raw score range the judge returns; default [0, 1]. Normalized as (raw - min) / (max - min) */
  scoreRange?: [number, number];
  model: string;
  temperature?: number;
  signal?: AbortSignal;
};

export type RubricResult = CheckResult & {
  /** judge's rationale (one sentence, per prompt convention) */
  rationale: string;
  /** raw score before normalization */
  rawScore: number;
  /** judge output before parsing */
  raw: string;
  usage: Usage | null;
  costUsd: number | null;
  model: string;
};
