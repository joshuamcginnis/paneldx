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
 * pass/fail = score >= threshold, computed here — the single source of truth.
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
  return rel ? readFileSync(join(encDir, rel), "utf8") : "";
}

function buildSutInput(transcript: string, fhir: string): string {
  const parts = [`VISIT TRANSCRIPT:\n${transcript.trim()}`];
  if (fhir) parts.push(`PATIENT CHART (FHIR):\n${fhir.trim()}`);
  return parts.join("\n\n");
}

/** call the SUT's OpenAI-compatible endpoint and return the completion content */
export async function callSut(
  sutUrl: string,
  input: string,
  signal?: AbortSignal,
): Promise<string> {
  const res = await fetch(`${sutUrl.replace(/\/$/, "")}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "paneldx-sut", messages: [{ role: "user", content: input }] }),
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new LlmError("server", `SUT request failed: ${res.status} ${text.slice(0, 200)}`, {
      status: res.status,
      retryable: res.status >= 500,
    });
  }
  const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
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
  const hasRubric = manifest.checks.some((c) => c.type === "llm-rubric");
  if (hasRubric && !opts.llm)
    throw new Error("panel has llm-rubric checks but no LLM client was provided");

  const checks: CheckRecord[] = [];
  for (const enc of panel.encounters) {
    const encDir = join(dir, "encounters", enc.id);
    const transcript = readInput(encDir, enc.inputs.transcript);
    const fhir = readInput(encDir, enc.inputs.fhir);
    const reference = readInput(encDir, enc.inputs.reference);
    const output = await callSut(opts.sutUrl, buildSutInput(transcript, fhir), opts.signal);

    for (const applied of enc.checks) {
      const check = manifest.checks.find((c) => c.id === applied.id);
      if (!check) continue; // validate already reported this
      const threshold = applied.threshold ?? check.defaultThreshold;
      const ts = now().toISOString();
      const base = {
        type: "check" as const,
        panelId: manifest.id,
        panelVersion: manifest.version,
        encounterId: enc.id,
        checkId: check.id,
        checkType: check.type,
        taxonomy: check.taxonomy,
        labels: enc.labels,
        ts,
      };

      if (check.type === "deterministic") {
        const result = runDeterministicCheck({
          checkId: check.id,
          kind: check.kind,
          facts: enc.facts,
          output,
        });
        checks.push({
          ...base,
          score: result.score,
          threshold,
          pass: result.score >= threshold,
          detail: result.detail,
        });
      } else {
        if (!opts.llm) throw new Error("unreachable: rubric checks without LLM client");
        const result = await runRubricCheck(opts.llm.client, {
          checkId: check.id,
          promptTemplate: readFileSync(join(dir, check.prompt), "utf8"),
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
          score: result.score,
          threshold,
          pass: result.score >= threshold,
          detail: result.detail,
          rawScore: result.rawScore,
          judgeModel: result.model,
          usage: result.usage,
          costUsd: result.costUsd,
        });
      }
    }
  }

  const failed = checks.filter((c) => !c.pass).length;
  const costs = checks.map((c) => c.costUsd).filter((c): c is number => typeof c === "number");
  const run: RunRecord = {
    type: "run",
    panelId: manifest.id,
    panelVersion: manifest.version,
    sut: opts.sutUrl,
    ...(opts.llm !== undefined ? { judgeModel: opts.llm.model } : {}),
    ts: now().toISOString(),
    totals: {
      encounters: panel.encounters.length,
      checks: checks.length,
      passed: checks.length - failed,
      failed,
      costUsd: costs.length > 0 ? costs.reduce((a, b) => a + b, 0) : null,
    },
  };
  return { run, checks };
}
