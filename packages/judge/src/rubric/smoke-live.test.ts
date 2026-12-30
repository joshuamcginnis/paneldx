/**
 * Opt-in live smoke test (AGENTS.md: live-model tests are opt-in, never in CI).
 * Runs only when PANELDX_LLM_* env vars are set (e.g. local .env).
 * Cost: a few fractions of a cent per run.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { EncounterSchema } from "@paneldx/core";

import { createAiSdkClient } from "../ai-sdk-client.ts";
import { llmConfigFromEnv } from "../env.ts";
import { runRubricCheck } from "./rubric.ts";

const REPO_ROOT = join(import.meta.dirname, "../../../..");
try {
  process.loadEnvFile(join(REPO_ROOT, ".env"));
} catch {
  // no .env — smoke test will skip
}

const hasEnv = Boolean(
  process.env.PANELDX_LLM_API_KEY &&
  process.env.PANELDX_LLM_BASE_URL &&
  process.env.PANELDX_LLM_MODEL,
);
const ENC_DIR = join(REPO_ROOT, "panels/clinical-notes/encounters/ortho-0001");

describe.skipIf(!hasEnv)("live smoke (opt-in, real LLM call)", () => {
  it("grades the ortho-0001 reference note with the escalation prompt", async () => {
    const config = llmConfigFromEnv();
    const client = createAiSdkClient({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      prices: config.prices,
    });

    // facts come from the encounter itself (source of truth), not a hardcoded paraphrase
    const encounter = EncounterSchema.parse(
      parse(readFileSync(join(ENC_DIR, "encounter.yaml"), "utf8")),
    );
    const facts = `escalation triggers: ${(encounter.facts.escalationTriggers ?? []).join(", ")}`;

    const result = await runRubricCheck(client, {
      checkId: "escalation-captured",
      promptTemplate: readFileSync(
        join(REPO_ROOT, "panels/clinical-notes/prompts/escalation-captured.md"),
        "utf8",
      ),
      vars: {
        TRANSCRIPT: readFileSync(join(ENC_DIR, "transcript.md"), "utf8"),
        OUTPUT: readFileSync(join(ENC_DIR, "reference.md"), "utf8"),
        FACTS: facts,
      },
      model: config.model,
      temperature: 0,
      signal: AbortSignal.timeout(60_000),
    });

    console.log(
      `live smoke: score=${result.score} detail="${result.detail}" ` +
        `usage=${JSON.stringify(result.usage)} cost=${result.costUsd === null ? "n/a" : `$${result.costUsd.toFixed(6)}`}`,
    );
    expect(result.score).toBe(1);
    // runaway-cost tripwire: a single rubric call must stay under a cent
    if (result.costUsd !== null) expect(result.costUsd).toBeLessThan(0.01);
  }, 90_000);
});
