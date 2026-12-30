import { z } from "zod";

import type { ChatMessage, LlmClient } from "../types.ts";
import type { RubricContext, RubricResult } from "./types.ts";

/**
 * llm-rubric check executor: substitute vars into the panel's judge prompt,
 * get a schema-validated { score, rationale } from the judge, normalize the
 * score into the 0..1 threshold domain.
 *
 * Conventions (panel authors rely on these):
 * - prompts use {{VAR}} placeholders, substituted verbatim
 * - judge returns JSON { "score": <number in scoreRange>, "rationale": "<one sentence>" }
 * - scoreRange defaults to [0, 1]; normalized = (raw - min) / (max - min), clamped to [0, 1]
 * - `pass` here means a perfect normalized score; threshold evaluation is the
 *   runner's job (DX-9), same semantics as deterministic checks
 */

const JUDGE_OUTPUT_SCHEMA = z.object({
  score: z.number(),
  rationale: z.string(),
});

export function substituteVars(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key: string) => {
    const value = vars[key];
    if (value === undefined) throw new Error(`judge prompt references unknown var {{${key}}}`);
    return value;
  });
}

export function normalizeScore(raw: number, [min, max]: [number, number]): number {
  const normalized = (raw - min) / (max - min);
  return Math.min(1, Math.max(0, normalized));
}

export function buildJudgeMessages(ctx: RubricContext): ChatMessage[] {
  return [{ role: "user", content: substituteVars(ctx.promptTemplate, ctx.vars) }];
}

export async function runRubricCheck(client: LlmClient, ctx: RubricContext): Promise<RubricResult> {
  const result = await client.complete({
    model: ctx.model,
    messages: buildJudgeMessages(ctx),
    schema: JUDGE_OUTPUT_SCHEMA,
    ...(ctx.temperature !== undefined ? { temperature: ctx.temperature } : {}),
    ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
  });

  const range = ctx.scoreRange ?? [0, 1];
  const normalized = normalizeScore(result.value.score, range);

  return {
    checkId: ctx.checkId,
    score: normalized,
    pass: normalized === 1,
    detail: result.value.rationale,
    rationale: result.value.rationale,
    rawScore: result.value.score,
    raw: result.raw,
    usage: result.usage,
    costUsd: result.costUsd,
    model: result.model,
  };
}
