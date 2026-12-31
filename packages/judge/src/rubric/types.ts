import type { CheckResult } from "../checks/types.ts";
import type { Usage } from "../types.ts";

/** Input for one llm-rubric check execution against one target output. */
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
  /** raw score before normalization */
  rawScore: number;
  /** raw judge output; for structured (schema) calls this is the re-serialized parsed object */
  raw: string;
  usage: Usage | null;
  costUsd: number | null;
  model: string;
};
