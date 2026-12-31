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
      metadata: { paneldx: { harnessOnly: string[] } };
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
    // {{OUTPUT}} stripped to a static phrase; promptfoo's grading template supplies the output;
    // {{output}} would render EMPTY in assert values (test-vars-only context)
    expect(String(assertion.value)).toContain("the output above");
    expect(String(assertion.value)).not.toContain("{{OUTPUT}}");
    expect(String(assertion.value)).not.toContain("{{output}}");

    expect(harnessOnly).toEqual(["enc-0001/no-hallucinated-meds"]);
    expect(
      (config as { metadata: { paneldx: { harnessOnly: string[] } } }).metadata.paneldx.harnessOnly,
    ).toEqual(harnessOnly);
  });

  it("emits the required prompts key and nunjucks env syntax (not shell-style)", () => {
    const { yaml } = emitPromptfooConfig(makePanel());
    const config = parse(yaml) as { prompts: string[]; providers: { config: { url: string } }[] };
    expect(config.prompts).toEqual(["{{TRANSCRIPT}}"]);
    expect(config.providers[0]!.config.url).toContain("{{ env.TARGET_URL | default(");
    expect(yaml).not.toContain("${TARGET_URL");
  });

  it("references the target via env var, never a vendor string", () => {
    const { yaml } = emitPromptfooConfig(makePanel());
    expect(yaml).toContain("TARGET_URL");
    expect(yaml).not.toMatch(/fireworks|openai\.com|anthropic/i);
  });

  it("emits valid, parseable YAML with panel identity", () => {
    const { yaml } = emitPromptfooConfig(makePanel());
    const config = parse(yaml) as { description: string };
    expect(config.description).toContain("test-panel v0.1.0");
  });

  it("throws on an unknown check id (fail loud, never silently drop)", () => {
    const panel = makePanel();
    panel.encounters[0]!.checks = [{ id: "ghost-check" }];
    expect(() => emitPromptfooConfig(panel)).toThrow("ghost-check");
  });

  it("emits one test per encounter across multiple encounters", () => {
    const panel = makePanel();
    const enc2Dir = join(panel.dir, "encounters", "enc-0002");
    mkdirSync(enc2Dir, { recursive: true });
    writeFileSync(join(enc2Dir, "transcript.md"), "second dialogue");
    panel.encounters.push({
      ...panel.encounters[0]!,
      id: "enc-0002",
      labels: {},
      inputs: { transcript: "./transcript.md" },
      checks: [{ id: "no-hallucinated-meds" }],
    });
    const { yaml, harnessOnly } = emitPromptfooConfig(panel);
    const config = parse(yaml) as {
      tests: { description: string; vars: Record<string, string> }[];
    };
    expect(config.tests).toHaveLength(2);
    expect(config.tests[1]!.description).toBe("enc-0002"); // no bracket when labels are empty
    expect(config.tests[1]!.vars.TRANSCRIPT).toBe("second dialogue");
    expect(harnessOnly).toEqual(["enc-0001/no-hallucinated-meds", "enc-0002/no-hallucinated-meds"]);
  });
});
