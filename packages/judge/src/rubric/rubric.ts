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
 * - no `pass` field: pass/fail is score >= threshold, computed by the runner (DX-9)
 */

const JUDGE_OUTPUT_SCHEMA = z.object({
  // prompts may declare integer unions (1|2|3|4|5); the schema stays continuous
  // because the default [0,1] range is continuous — rawScore preserves the evidence
  score: z.number(),
  rationale: z.string(),
});

export function substituteVars(template: string, vars: Record<string, string>): string {
  const substituted = template.replace(
    /\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g,
    (match, key: string) => {
      const value = vars[key];
      if (value === undefined) throw new Error(`judge prompt references unknown var {{${key}}}`);
      return value;
    },
  );
  // any "{{" still present after substitution is malformed (unclosed, spaced, etc.) — fail loud
  const leftover = /\{\{/.exec(substituted);
  if (leftover)
    throw new Error(
      `malformed placeholder in judge prompt near: "${substituted.slice(Math.max(0, leftover.index - 20), leftover.index + 20)}"`,
    );
  return substituted;
}

export function normalizeScore(raw: number, [min, max]: [number, number]): number {
  if (max <= min) throw new Error(`invalid scoreRange [${min}, ${max}]: max must be > min`);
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
    detail: result.value.rationale,
    rawScore: result.value.score,
    raw: result.raw,
    usage: result.usage,
    costUsd: result.costUsd,
    model: result.model,
  };
}
