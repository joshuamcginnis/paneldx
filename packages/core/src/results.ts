import { z } from "zod";

/**
 * results.jsonl format — the contract between runs and everything downstream
 * (gate diffing, dashboards, adapters). One run = a "run" header line followed
 * by one "check" line per check execution.
 */

export const UsageRecordSchema = z.strictObject({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
});

export const RunRecordSchema = z.strictObject({
  type: z.literal("run"),
  panelId: z.string().min(1),
  panelVersion: z.string().min(1),
  sut: z.string().min(1),
  judgeModel: z.string().optional(),
  ts: z.string().min(1),
  totals: z.strictObject({
    encounters: z.number().int().nonnegative(),
    checks: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** sum of known check costs; null when no prices/usage were available */
    costUsd: z.number().nullable(),
  }),
});

export const CheckRecordSchema = z.strictObject({
  type: z.literal("check"),
  panelId: z.string().min(1),
  panelVersion: z.string().min(1),
  encounterId: z.string().min(1),
  checkId: z.string().min(1),
  checkType: z.enum(["deterministic", "llm-rubric"]),
  taxonomy: z.string().min(1),
  /** normalized 0..1 */
  score: z.number().min(0).max(1),
  threshold: z.number().min(0).max(1),
  /** score >= threshold (computed by the runner — single source of truth) */
  pass: z.boolean(),
  detail: z.string(),
  labels: z.record(z.string(), z.string()),
  rawScore: z.number().optional(),
  judgeModel: z.string().optional(),
  usage: UsageRecordSchema.nullable().optional(),
  costUsd: z.number().nullable().optional(),
  ts: z.string().min(1),
});

export type RunRecord = z.infer<typeof RunRecordSchema>;
export type CheckRecord = z.infer<typeof CheckRecordSchema>;
export type ResultsLine = RunRecord | CheckRecord;

export function toJsonl(lines: ResultsLine[]): string {
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

export function parseJsonl(content: string): ResultsLine[] {
  return content
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const parsed: unknown = JSON.parse(line);
      const run = RunRecordSchema.safeParse(parsed);
      if (run.success) return run.data;
      const check = CheckRecordSchema.safeParse(parsed);
      if (check.success) return check.data;
      throw new Error(`invalid results line: ${line.slice(0, 120)}`);
    });
}
