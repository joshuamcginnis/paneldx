import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ValidatedPanel } from "@paneldx/core";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import { emitPromptfooConfig } from "./promptfoo.ts";

function makePanel(): ValidatedPanel {
  const root = mkdtempSync(join(tmpdir(), "paneldx-adapter-"));
  const dir = join(root, "panels", "test-panel");
  const encDir = join(dir, "encounters", "enc-0001");
  mkdirSync(join(dir, "prompts"), { recursive: true });
  mkdirSync(encDir, { recursive: true });
  writeFileSync(join(dir, "prompts", "rubric.md"), "Grade.\n{{TRANSCRIPT}}\n{{OUTPUT}}");
  writeFileSync(join(encDir, "transcript.md"), "patient dialogue");
  writeFileSync(join(encDir, "fhir.json"), '{"resourceType":"Bundle"}');

  return {
    dir,
    manifest: {
      id: "test-panel",
      name: "T",
      description: "d",
      schemaVersion: "0.1.0",
      version: "0.1.0",
      task: "t",
      checks: [
        {
          id: "no-hallucinated-meds",
          type: "deterministic",
          kind: "medication-not-in-chart",
          taxonomy: "hallucination",
          description: "d",
          defaultThreshold: 1.0,
        },
        {
          id: "escalation-captured",
          type: "llm-rubric",
          prompt: "./prompts/rubric.md",
          taxonomy: "missed-escalation",
          description: "d",
          defaultThreshold: 0.95,
        },
      ],
    },
    encounters: [
      {
        id: "enc-0001",
        summary: "s",
        labels: { specialty: "orthopedics", language: "en" },
        inputs: { transcript: "./transcript.md", fhir: "./fhir.json" },
        facts: { medicationsInChart: ["ibuprofen"] },
        checks: [{ id: "no-hallucinated-meds" }, { id: "escalation-captured", threshold: 1.0 }],
        origin: "hand-authored",
        reviewStatus: "author-reviewed",
      },
    ],
  };
}

describe("emitPromptfooConfig", () => {
  it("emits one test per encounter with rubric asserts and taxonomy-prefixed metrics", () => {
    const { yaml, harnessOnly } = emitPromptfooConfig(makePanel());
    const config = parse(yaml) as {
      tests: { vars: Record<string, string>; assert: Record<string, unknown>[] }[];
      paneldx: { harnessOnly: string[] };
    };

    expect(config.tests).toHaveLength(1);
    const test = config.tests[0]!;
    expect(test.vars.encounterId).toBe("enc-0001");
    expect(test.vars.TRANSCRIPT).toBe("patient dialogue");
    expect(test.vars.specialty).toBe("orthopedics");

    expect(test.assert).toHaveLength(1); // deterministic check is NOT emitted as assert
    const assertion = test.assert[0]!;
    expect(assertion).toMatchObject({
      type: "llm-rubric",
      threshold: 1.0, // per-encounter override resolved
      metric: "missed-escalation.escalation-captured", // taxonomy survives translation
    });
    // {{OUTPUT}} rewritten to promptfoo's {{output}}
    expect(String(assertion.value)).toContain("{{output}}");
    expect(String(assertion.value)).not.toContain("{{OUTPUT}}");

    expect(harnessOnly).toEqual(["enc-0001/no-hallucinated-meds"]);
    expect(config.paneldx.harnessOnly).toEqual(harnessOnly);
  });

  it("references the SUT via env var, never a vendor string", () => {
    const { yaml } = emitPromptfooConfig(makePanel());
    expect(yaml).toContain("SUT_URL");
    expect(yaml).not.toMatch(/fireworks|openai\.com|anthropic/i);
  });

  it("emits valid, parseable YAML with panel identity", () => {
    const { yaml } = emitPromptfooConfig(makePanel());
    const config = parse(yaml) as { description: string };
    expect(config.description).toContain("test-panel v0.1.0");
  });
});
