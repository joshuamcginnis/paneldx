import { z } from "zod";

/**
 * results.jsonl format: the contract between runs and everything downstream
 * (gate diffing, dashboards, adapters). One run = a "run" header line followed
 * by one "check" line per check execution. Every line carries runId so results
 * remain attributable when concatenated or ingested.
 */

export const UsageRecordSchema = z.strictObject({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
});

export const RunRecordSchema = z.strictObject({
  type: z.literal("run"),
  runId: z.string().min(1),
  panelId: z.string().min(1),
  panelVersion: z.string().min(1),
  target: z.string().min(1),
  judgeModel: z.string().optional(),
  ts: z.string().min(1),
  durationMs: z.number().nonnegative(),
  totals: z.strictObject({
    encounters: z.number().int().nonnegative(),
    checks: z.number().int().nonnegative(),
    passed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** encounters whose target call errored (their checks are recorded as failed) */
    errors: z.number().int().nonnegative(),
    /** judge-model cost only (target cost is not tracked in v0); null when no prices/usage */
    costUsd: z.number().nullable(),
  }),
});

export const CheckRecordSchema = z.strictObject({
  type: z.literal("check"),
  runId: z.string().min(1),
  panelId: z.string().min(1),
  panelVersion: z.string().min(1),
  encounterId: z.string().min(1),
  checkId: z.string().min(1),
  checkType: z.enum(["deterministic", "llm-rubric"]),
  taxonomy: z.string().min(1),
  /** normalized 0..1 */
  score: z.number().min(0).max(1),
  threshold: z.number().min(0).max(1),
  /** score >= threshold (computed by the runner; single source of truth) */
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
  if (lines.length === 0) return "";
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
}

/**
 * Legacy alias: pre-rename runs recorded the target URL as "sut". Accept it on
 * parse so old baselines still diff; writes always use "target".
 */
function legacyTargetAlias(parsed: unknown): unknown {
  if (typeof parsed !== "object" || parsed === null) return parsed;
  const o = parsed as Record<string, unknown>;
  if (o.type === "run" && typeof o.sut === "string" && o.target === undefined) {
    const { sut, ...rest } = o;
    return { ...rest, target: sut };
  }
  return parsed;
}

/** Parse and structurally validate a results file: exactly one run header, first; checks after. */
export function parseJsonl(content: string): ResultsLine[] {
  const lines: ResultsLine[] = [];
  const seenCheckKeys = new Set<string>();
  let runHeaders = 0;
  const raw = content.split("\n").filter((line) => line.trim().length > 0);
  raw.forEach((line, idx) => {
    const lineNo = idx + 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`invalid JSON on line ${lineNo}: ${line.slice(0, 120)}`);
    }
    const run = RunRecordSchema.safeParse(legacyTargetAlias(parsed));
    if (run.success) {
      runHeaders += 1;
      if (lines.length > 0) throw new Error(`run header must be the first line (line ${lineNo})`);
      if (runHeaders > 1) throw new Error(`multiple run headers (line ${lineNo})`);
      lines.push(run.data);
      return;
    }
    const check = CheckRecordSchema.safeParse(parsed);
    if (check.success) {
      if (runHeaders === 0) throw new Error(`check record before run header (line ${lineNo})`);
      const key = `${check.data.encounterId}/${check.data.checkId}`;
      if (seenCheckKeys.has(key))
        throw new Error(`duplicate check record "${key}" (line ${lineNo})`);
      seenCheckKeys.add(key);
      lines.push(check.data);
      return;
    }
    throw new Error(`invalid results line ${lineNo}: ${line.slice(0, 120)}`);
  });
  if (raw.length > 0 && runHeaders === 0) throw new Error("missing run header");
  return lines;
}
