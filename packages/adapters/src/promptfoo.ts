import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ValidatedPanel } from "@paneldx/core";
import { stringify } from "yaml";

/**
 * promptfoo emitter: a DUMB TRANSLATOR (AGENTS.md: no logic in adapters).
 *
 * Mapping:
 * - one promptfoo `test` per encounter; vars carry transcript/chart/facts
 * - llm-rubric checks → `assert` entries, metric named "<taxonomy>.<checkId>"
 *   (taxonomy ids survive translation so runs can filter by failure mode)
 * - deterministic checks CANNOT be expressed in promptfoo; they're listed in
 *   the config's `paneldx.harnessOnly` metadata block and counted in warnings
 * - the judge model/endpoint are promptfoo's own provider config; we reference
 *   env vars, never vendor strings (provider neutrality)
 */

export type PromptfooEmitResult = {
  yaml: string;
  /** deterministic checks promptfoo can't express (run them via paneldx) */
  harnessOnly: string[];
};

export function emitPromptfooConfig(panel: ValidatedPanel): PromptfooEmitResult {
  const { manifest, dir } = panel;
  const harnessOnly: string[] = [];

  const tests = panel.encounters.map((enc) => {
    const encDir = join(dir, "encounters", enc.id);
    const transcript = readFileSync(join(encDir, enc.inputs.transcript), "utf8").trim();
    const fhir = enc.inputs.fhir ? readFileSync(join(encDir, enc.inputs.fhir), "utf8").trim() : "";

    const assert: Record<string, unknown>[] = [];
    for (const applied of enc.checks) {
      const check = manifest.checks.find((c) => c.id === applied.id);
      if (!check)
        throw new Error(
          `encounter "${enc.id}" applies unknown check "${applied.id}" (validate the panel first)`,
        );
      const threshold = applied.threshold ?? check.defaultThreshold;
      if (check.type === "llm-rubric") {
        // promptfoo renders assert values with TEST VARS only ({{output}} is NOT in
        // that context and renders EMPTY); its grading template supplies the target
        // output itself. Strip our {{OUTPUT}} placeholder to a static phrase.
        const promptText = readFileSync(join(dir, check.prompt), "utf8").replaceAll(
          "{{OUTPUT}}",
          "the output above",
        );
        assert.push({
          type: "llm-rubric",
          value: promptText,
          threshold,
          metric: `${check.taxonomy}.${check.id}`,
        });
      } else {
        harnessOnly.push(`${enc.id}/${check.id}`);
      }
    }

    const labelStr = Object.entries(enc.labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    return {
      description: labelStr ? `${enc.id} [${labelStr}]` : enc.id,
      vars: {
        // labels first so reserved keys (TRANSCRIPT/CHART/FACTS/encounterId) always win
        ...enc.labels,
        encounterId: enc.id,
        TRANSCRIPT: transcript,
        CHART: fhir,
        FACTS: stringify(enc.facts).trim(),
      },
      assert,
    };
  });

  const config = {
    description: `${manifest.id} v${manifest.version}; emitted by paneldx; do not edit by hand`,
    // promptfoo requires a prompts key; content is unused for http providers with an explicit body
    prompts: ["{{TRANSCRIPT}}"],
    // promptfoo http provider: point at any OpenAI-compatible target endpoint.
    // promptfoo renders nunjucks {{ env.VAR }} templates, NOT shell-style ${VAR}.
    providers: [
      {
        id: "http",
        config: {
          url: '{{ env.TARGET_URL | default("http://127.0.0.1:8787") }}/v1/chat/completions',
          method: "POST",
          headers: { "content-type": "application/json" },
          body: {
            model: "paneldx-target",
            messages: [
              {
                role: "user",
                content: "VISIT TRANSCRIPT:\n{{TRANSCRIPT}}\n\nPATIENT CHART (FHIR):\n{{CHART}}",
              },
            ],
          },
          transformResponse: "json.choices[0].message.content",
        },
      },
    ],
    tests,
    // promptfoo strips unknown top-level keys; metadata is the sanctioned slot
    metadata: {
      paneldx: {
        harnessOnly,
        note: "deterministic checks are harness-only (run them via paneldx). llm-rubric asserts require a grading provider: pass --grader or configure defaultTest.options.provider in promptfoo.",
      },
    },
  };

  return { yaml: stringify(config), harnessOnly };
}
