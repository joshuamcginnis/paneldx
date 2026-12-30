import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
    expect(panel?.encounters.length).toBeGreaterThanOrEqual(1);
    expect(panel?.encounters.some((e) => e.id === "ortho-0001")).toBe(true);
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

  it("flags a check applied twice within one encounter", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: {
        ...VALID_ENCOUNTER,
        checks: [{ id: "no-hallucinated-meds" }, { id: "no-hallucinated-meds" }],
      },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("duplicate-check-application");
  });

  it("flags gold sets referencing unknown checks/encounters/outputs", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    mkdirSync(join(panelDir, "gold"), { recursive: true });
    writeFileSync(
      join(panelDir, "gold", "nope.yaml"),
      stringify({
        checkId: "nope",
        entries: [
          {
            id: "g1",
            encounterId: "ghost",
            output: "gold/samples/missing.md",
            expectedVerdict: "pass",
            rationale: "r",
          },
        ],
      }),
    );
    const found = codes(panelDir, taxonomyPath);
    expect(found).toContain("unknown-check");
    expect(found).toContain("unknown-encounter");
    expect(found).toContain("missing-input-file");
  });

  it("flags gold sets targeting deterministic checks", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    mkdirSync(join(panelDir, "gold"), { recursive: true });
    writeFileSync(
      join(panelDir, "gold", "no-hallucinated-meds.yaml"),
      stringify({
        checkId: "no-hallucinated-meds",
        entries: [
          {
            id: "g1",
            encounterId: "enc-0001",
            output: "encounters/enc-0001/transcript.md",
            expectedVerdict: "pass",
            rationale: "r",
          },
        ],
      }),
    );
    expect(codes(panelDir, taxonomyPath)).toContain("gold-on-deterministic");
  });

  it("accepts a valid gold set", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    mkdirSync(join(panelDir, "gold"), { recursive: true });
    writeFileSync(
      join(panelDir, "gold", "some-rubric.yaml"),
      stringify({
        checkId: "some-rubric",
        entries: [
          {
            id: "g1",
            encounterId: "enc-0001",
            output: "encounters/enc-0001/transcript.md",
            expectedVerdict: "pass",
            rationale: "r",
          },
        ],
      }),
    );
    expect(validatePanel(panelDir, { taxonomyPath }).diagnostics).toEqual([]);
  });

  it("flags gold duplicates and filename convention", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    mkdirSync(join(panelDir, "gold"), { recursive: true });
    const gold = {
      checkId: "some-rubric",
      entries: [
        {
          id: "g1",
          encounterId: "enc-0001",
          output: "encounters/enc-0001/transcript.md",
          expectedVerdict: "pass",
          rationale: "r",
        },
        {
          id: "g1",
          encounterId: "enc-0001",
          output: "encounters/enc-0001/transcript.md",
          expectedVerdict: "fail",
          rationale: "r",
        },
      ],
    };
    writeFileSync(join(panelDir, "gold", "some-rubric.yaml"), stringify(gold));
    writeFileSync(join(panelDir, "gold", "other-name.yaml"), stringify(gold));
    const found = codes(panelDir, taxonomyPath);
    expect(found).toContain("duplicate-gold-check");
    expect(found).toContain("duplicate-gold-entry");
    expect(found).toContain("gold-filename-mismatch");
  });

  it("flags gold outputs escaping the panel", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    mkdirSync(join(panelDir, "gold"), { recursive: true });
    writeFileSync(
      join(panelDir, "gold", "some-rubric.yaml"),
      stringify({
        checkId: "some-rubric",
        entries: [
          {
            id: "g1",
            encounterId: "enc-0001",
            output: "../../outside.md",
            expectedVerdict: "pass",
            rationale: "r",
          },
        ],
      }),
    );
    expect(codes(panelDir, taxonomyPath)).toContain("path-escapes-panel");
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

  it("reports malformed YAML as a diagnostic, not a crash", () => {
    const root = mkdtempSync(join(tmpdir(), "paneldx-test-"));
    const taxonomyPath = join(root, "taxonomy.yaml");
    writeFileSync(taxonomyPath, stringify(VALID_TAXONOMY));
    const panelDir = join(root, "panels", "test-panel");
    mkdirSync(panelDir, { recursive: true });
    writeFileSync(join(panelDir, "panel.yaml"), "checks: [unclosed\n  bad indent");
    const { diagnostics, panel } = validatePanel(panelDir, { taxonomyPath });
    expect(diagnostics.map((d) => d.code)).toContain("invalid-yaml");
    expect(panel).toBeUndefined();
  });

  it("flags duplicate taxonomy entry ids", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      taxonomy: {
        version: "0.1.0",
        entries: [VALID_TAXONOMY.entries[0], VALID_TAXONOMY.entries[0]],
      },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("duplicate-taxonomy-id");
  });

  it("flags input refs that escape the encounter dir", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      encounter: { ...VALID_ENCOUNTER, inputs: { transcript: "../../../../taxonomy.yaml" } },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("path-escapes-panel");
  });

  it("flags prompt refs that escape the panel dir", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: {
        ...VALID_MANIFEST,
        checks: [{ ...VALID_MANIFEST.checks[1], prompt: "../../outside.md" }],
      },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("path-escapes-panel");
  });

  it("rejects unsupported schemaVersion", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: { ...VALID_MANIFEST, schemaVersion: "99.0.0" },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("unsupported-schema-version");
  });

  it("warns when encounters/ is empty", () => {
    const { panelDir, taxonomyPath } = makeFixture();
    rmSync(join(panelDir, "encounters", "enc-0001"), { recursive: true });
    expect(codes(panelDir, taxonomyPath)).toContain("no-encounters");
  });

  it("warns when encounter id does not match its directory", () => {
    const root = mkdtempSync(join(tmpdir(), "paneldx-test-"));
    const taxonomyPath = join(root, "taxonomy.yaml");
    writeFileSync(taxonomyPath, stringify(VALID_TAXONOMY));
    const panelDir = join(root, "panels", "test-panel");
    const encDir = join(panelDir, "encounters", "typo-dir");
    mkdirSync(encDir, { recursive: true });
    mkdirSync(join(panelDir, "prompts"), { recursive: true });
    writeFileSync(join(panelDir, "panel.yaml"), stringify(VALID_MANIFEST));
    writeFileSync(join(panelDir, "prompts", "some-rubric.md"), "prompt");
    writeFileSync(join(encDir, "encounter.yaml"), stringify(VALID_ENCOUNTER));
    writeFileSync(join(encDir, "transcript.md"), "dialogue");
    expect(codes(panelDir, taxonomyPath)).toContain("id-dir-mismatch");
  });

  it("flags judgeTemperature out of range", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: { ...VALID_MANIFEST, defaults: { judgeModel: "m", judgeTemperature: 3 } },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("invalid-structure");
  });

  it("flags an invalid scoreRange", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: {
        ...VALID_MANIFEST,
        checks: [VALID_MANIFEST.checks[0], { ...VALID_MANIFEST.checks[1], scoreRange: [5, 1] }],
      },
    });
    expect(codes(panelDir, taxonomyPath)).toContain("invalid-structure");
  });

  it("accepts a valid scoreRange", () => {
    const { panelDir, taxonomyPath } = makeFixture({
      manifest: {
        ...VALID_MANIFEST,
        checks: [VALID_MANIFEST.checks[0], { ...VALID_MANIFEST.checks[1], scoreRange: [1, 5] }],
      },
    });
    expect(validatePanel(panelDir, { taxonomyPath }).diagnostics).toEqual([]);
  });
});
