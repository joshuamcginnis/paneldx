import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { stringify } from "yaml";

import { hasErrors } from "./diagnostics.ts";
import { validatePanel } from "./validate.ts";

const REPO_ROOT = join(import.meta.dirname, "../../..");

const VALID_TAXONOMY = {
  version: "0.1.0",
  entries: [{ id: "hallucination", name: "Hallucination", definition: "d", example: "e" }],
};

const VALID_MANIFEST = {
  id: "test-panel",
  name: "Test Panel",
  description: "d",
  schemaVersion: "0.1.0",
  version: "0.1.0",
  task: "test-task",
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
      id: "some-rubric",
      type: "llm-rubric",
      prompt: "./prompts/some-rubric.md",
      taxonomy: "hallucination",
      description: "d",
      defaultThreshold: 0.8,
    },
  ],
};

const VALID_ENCOUNTER = {
  id: "enc-0001",
  summary: "s",
  labels: { specialty: "orthopedics" },
  inputs: { transcript: "./transcript.md" },
  facts: { medicationsInChart: ["ibuprofen"] },
  checks: [{ id: "no-hallucinated-meds" }, { id: "some-rubric", threshold: 0.9 }],
  origin: "hand-authored",
  reviewStatus: "author-reviewed",
};

type FixtureOverrides = {
  taxonomy?: unknown;
  manifest?: unknown;
  encounter?: unknown;
  withPromptFile?: boolean;
  withTranscript?: boolean;
};

function makeFixture(overrides: FixtureOverrides = {}): { panelDir: string; taxonomyPath: string } {
  const root = mkdtempSync(join(tmpdir(), "paneldx-test-"));
  const taxonomyPath = join(root, "taxonomy.yaml");
  writeFileSync(taxonomyPath, stringify(overrides.taxonomy ?? VALID_TAXONOMY));

  const panelDir = join(root, "panels", "test-panel");
  mkdirSync(join(panelDir, "prompts"), { recursive: true });
  writeFileSync(join(panelDir, "panel.yaml"), stringify(overrides.manifest ?? VALID_MANIFEST));
  if (overrides.withPromptFile ?? true)
    writeFileSync(join(panelDir, "prompts", "some-rubric.md"), "prompt");

  const encDir = join(panelDir, "encounters", "enc-0001");
  mkdirSync(encDir, { recursive: true });
  writeFileSync(join(encDir, "encounter.yaml"), stringify(overrides.encounter ?? VALID_ENCOUNTER));
  if (overrides.withTranscript ?? true) writeFileSync(join(encDir, "transcript.md"), "dialogue");

  return { panelDir, taxonomyPath };
}

function codes(panelDir: string, taxonomyPath: string): string[] {
  return validatePanel(panelDir, { taxonomyPath }).diagnostics.map((d) => d.code);
}

describe("validatePanel", () => {
  it("accepts the real clinical-notes panel in this repo", () => {
    const { diagnostics, panel } = validatePanel(join(REPO_ROOT, "panels/clinical-notes"), {
      taxonomyPath: join(REPO_ROOT, "taxonomy.yaml"),
    });
    expect(diagnostics).toEqual([]);
    expect(panel?.encounters).toHaveLength(1);
  });

  it("accepts a valid fixture", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    expect(validatePanel(panelDir, { taxonomyPath }).diagnostics).toEqual([]);
  });

  it("flags an unknown check id applied by an encounter", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: { ...VALID_ENCOUNTER, checks: [{ id: "nope" }] },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("unknown-check");
  });

  it("flags an unknown taxonomy reference", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: {
        ...VALID_MANIFEST,
        checks: [{ ...VALID_MANIFEST.checks[0], taxonomy: "not-a-mode" }],
      },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("unknown-taxonomy");
  });

  it("flags a threshold outside [0,1]", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: { ...VALID_ENCOUNTER, checks: [{ id: "no-hallucinated-meds", threshold: 1.5 }] },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("invalid-structure");
  });

  it("flags a missing rubric prompt file", () => {
    const { panelDir, taxonomyPath } = makeFixture({ withPromptFile: false });
    expect(codes(panelDir, taxonomyPath)).toContain("missing-prompt-file");
  });

  it("flags a missing input file", () => {
    const { panelDir, taxonomyPath } = makeFixture({ withTranscript: false });
    expect(codes(panelDir, taxonomyPath)).toContain("missing-input-file");
  });

  it("flags a deterministic check applied without its required facts", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: { ...VALID_ENCOUNTER, facts: {} },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("missing-facts");
  });

  it("flags duplicate check ids", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: { ...VALID_MANIFEST, checks: [VALID_MANIFEST.checks[0], VALID_MANIFEST.checks[0]] },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("duplicate-check-id");
  });

  it("flags unknown fields (strict contract)", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: { ...VALID_ENCOUNTER, slice: { specialty: "orthopedics" } },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("invalid-structure");
  });

  it("returns no panel when errors exist", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: { ...VALID_ENCOUNTER, checks: [{ id: "nope" }] },
    });
    const result = validatePanel(panelDir, { taxonomyPath });
    expect(hasErrors(result.diagnostics)).toBe(true);
    expect(result.panel).toBeUndefined();
  });
});
