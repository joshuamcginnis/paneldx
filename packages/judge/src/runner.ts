import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CheckRecord, RunRecord, ValidatedPanel } from "@paneldx/core";
import { stringify } from "yaml";

import { runDeterministicCheck } from "./checks/index.ts";
import { runRubricCheck } from "./rubric/rubric.ts";
import { LlmError, type LlmClient } from "./types.ts";

/**
 * Panel runner: executes every encounter against a system-under-test endpoint,
 * evaluates every subscribed check, resolves thresholds, and produces the
 * results.jsonl records (run header + one check line per execution).
 *
 * Semantics (v0):
 * - pass/fail = score >= threshold, computed here — the single source of truth
 * - a failed SUT call records that encounter's checks as failed
 *   (score 0, detail "SUT error: …") and the run CONTINUES; totals.errors counts them
 * - judge/SUT vars use the same trimmed content sent to the SUT
 * - SUT request is minimally configurable (fixed model name, no auth) — v0 limit
 */

export type RunOptions = {
  /** base URL of the SUT's OpenAI-compatible endpoint, e.g. http://127.0.0.1:8787 */
  sutUrl: string;
  /** required when the panel has llm-rubric checks */
  llm?: { client: LlmClient; model: string; temperature?: number | undefined };
  signal?: AbortSignal;
  /** test hook for deterministic timestamps */
  now?: () => Date;
};

export type RunOutput = {
  run: RunRecord;
  checks: CheckRecord[];
};

function readInput(encDir: string, rel: string | undefined): string {
  return rel ? readFileSync(join(encDir, rel), "utf8").trim() : "";
}

function buildSutInput(transcript: string, fhir: string): string {
  const parts = [`VISIT TRANSCRIPT:\n${transcript}`];
  if (fhir) parts.push(`PATIENT CHART (FHIR):\n${fhir}`);
  return parts.join("\n\n");
}

function toSutError(e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  const message = e instanceof Error ? e.message : String(e);
  return new LlmError("unknown", `SUT request failed: ${message}`, { retryable: false });
}

/** call the SUT's OpenAI-compatible endpoint and return the completion content */
export async function callSut(
  sutUrl: string,
  input: string,
  signal?: AbortSignal,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch(`${sutUrl.replace(/\/$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "paneldx-sut", messages: [{ role: "user", content: input }] }),
      ...(signal !== undefined ? { signal } : {}),
    });
  } catch (e) {
    throw toSutError(e); // ECONNREFUSED, abort, DNS, …
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const message = `SUT request failed: ${res.status} ${text.slice(0, 200)}`;
    if (res.status === 429)
      throw new LlmError("rate_limit", message, { status: 429, retryable: true });
    if (res.status === 401 || res.status === 403)
      throw new LlmError("auth", message, { status: res.status, retryable: false });
    if (res.status >= 500)
      throw new LlmError("server", message, { status: res.status, retryable: true });
    throw new LlmError("unknown", message, { status: res.status, retryable: false });
  }
  let body: { choices?: { message?: { content?: string } }[] };
  try {
    body = (await res.json()) as typeof body;
  } catch (e) {
    throw toSutError(e); // non-JSON body
  }
  const content = body.choices?.[0]?.message?.content;
  if (typeof content !== "string")
    throw new LlmError("unknown", "SUT response missing choices[0].message.content", {
      retryable: false,
    });
  return content;
}

export async function runPanel(panel: ValidatedPanel, opts: RunOptions): Promise<RunOutput> {
  const { manifest, dir } = panel;
  const now = opts.now ?? (() => new Date());
  const startedAt = now().getTime();
  const runId = randomUUID();
  const hasRubric = manifest.checks.some((c) => c.type === "llm-rubric");
  if (hasRubric && !opts.llm)
    throw new Error("panel has llm-rubric checks but no LLM client was provided");

  // hoist rubric prompts once (fail fast on a missing file, before any spend)
  const promptTemplates = new Map<string, string>();
  for (const check of manifest.checks) {
    if (check.type === "llm-rubric")
      promptTemplates.set(check.id, readFileSync(join(dir, check.prompt), "utf8"));
  }

  const checks: CheckRecord[] = [];
  let errors = 0;
  for (const enc of panel.encounters) {
    const encDir = join(dir, "encounters", enc.id);
    const transcript = readInput(encDir, enc.inputs.transcript);
    const fhir = readInput(encDir, enc.inputs.fhir);
    const reference = readInput(encDir, enc.inputs.reference);
    const base = {
      type: "check" as const,
      runId,
      panelId: manifest.id,
      panelVersion: manifest.version,
      encounterId: enc.id,
      labels: enc.labels,
    };

    let output: string;
    try {
      output = await callSut(opts.sutUrl, buildSutInput(transcript, fhir), opts.signal);
    } catch (e) {
      // per-encounter failure: record all its checks as failed, continue the run
      errors += 1;
      const detail = `SUT error: ${e instanceof Error ? e.message : String(e)}`;
      for (const applied of enc.checks) {
        const check = manifest.checks.find((c) => c.id === applied.id);
        if (!check) continue;
        checks.push({
          ...base,
          checkId: check.id,
          checkType: check.type,
          taxonomy: check.taxonomy,
          score: 0,
          threshold: applied.threshold ?? check.defaultThreshold,
          pass: false,
          detail,
          ts: now().toISOString(),
        });
      }
      continue;
    }

    for (const applied of enc.checks) {
      const check = manifest.checks.find((c) => c.id === applied.id);
      if (!check) continue; // validate already reported this
      const threshold = applied.threshold ?? check.defaultThreshold;
      const ts = now().toISOString();

      if (check.type === "deterministic") {
        const result = runDeterministicCheck({
          checkId: check.id,
          kind: check.kind,
          facts: enc.facts,
          output,
        });
        checks.push({
          ...base,
          checkId: check.id,
          checkType: check.type,
          taxonomy: check.taxonomy,
          score: result.score,
          threshold,
          pass: result.score >= threshold,
          detail: result.detail,
          ts,
        });
      } else {
        if (!opts.llm) throw new Error("unreachable: rubric checks without LLM client");
        const result = await runRubricCheck(opts.llm.client, {
          checkId: check.id,
          promptTemplate: promptTemplates.get(check.id) ?? "",
          vars: {
            TRANSCRIPT: transcript,
            FACTS: stringify(enc.facts).trim(),
            OUTPUT: output,
            REFERENCE: reference,
            CHART: fhir,
          },
          ...(check.scoreRange !== undefined ? { scoreRange: check.scoreRange } : {}),
          model: opts.llm.model,
          ...(opts.llm.temperature !== undefined ? { temperature: opts.llm.temperature } : {}),
          ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
        });
        checks.push({
          ...base,
          checkId: check.id,
          checkType: check.type,
          taxonomy: check.taxonomy,
          score: result.score,
          threshold,
          pass: result.score >= threshold,
          detail: result.detail,
          rawScore: result.rawScore,
          judgeModel: result.model,
          usage: result.usage,
          costUsd: result.costUsd,
          ts,
        });
      }
    }
  }

  const failed = checks.filter((c) => !c.pass).length;
  const costs = checks.map((c) => c.costUsd).filter((c): c is number => typeof c === "number");
  const run: RunRecord = {
    type: "run",
    runId,
    panelId: manifest.id,
    panelVersion: manifest.version,
    sut: opts.sutUrl,
    ...(opts.llm !== undefined ? { judgeModel: opts.llm.model } : {}),
    ts: now().toISOString(),
    durationMs: Math.max(0, now().getTime() - startedAt),
    totals: {
      encounters: panel.encounters.length,
      checks: checks.length,
      passed: checks.length - failed,
      failed,
      errors,
      costUsd: costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : null,
    },
  };
  return { run, checks };
}
