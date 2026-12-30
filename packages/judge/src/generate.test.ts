import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  buildGenerationMessages,
  generatePanelDraft,
  materializeDraft,
  PanelDraftSchema,
  type PanelDraft,
} from "./generate.ts";
import type { CompletionRequest, CompletionResult, LlmClient } from "./types.ts";

const DRAFT: PanelDraft = {
  id: "chart-qa",
  name: "Chart Q&A",
  description: "Grounded chart question-answering.",
  task: "chart-qa",
  checks: [
    {
      type: "deterministic",
      id: "no-hallucinated-meds",
      kind: "medication-not-in-chart",
      taxonomy: "hallucination",
      description: "d",
      defaultThreshold: 1.0,
    },
    {
      type: "llm-rubric",
      id: "grounding",
      taxonomy: "grounding",
      description: "answers must be grounded in the chart",
      defaultThreshold: 0.9,
      prompt:
        'Grade.\n{{TRANSCRIPT}}\n{{OUTPUT}}\nReturn JSON only: { "score": 0|1, "rationale": "..." }',
    },
  ],
  encounters: [
    {
      id: "card-0001",
      summary: "synthetic cardiology encounter",
      labels: { specialty: "cardiology" },
      facts: { medicationsInChart: ["metoprolol 25mg"] },
      checks: [{ id: "no-hallucinated-meds" }, { id: "grounding", threshold: 0.95 }],
      transcript: "**Patient:** chest flutters sometimes.",
      fhir: '{"resourceType":"Bundle","type":"collection","entry":[]}',
    },
  ],
};

function draftClient(): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      expect(req.schema).toBeDefined();
      return { value: DRAFT as T, raw: "{}", usage: null, model: req.model, costUsd: null };
    },
  };
}

describe("generatePanelDraft", () => {
  it("returns a schema-conformant draft", async () => {
    const draft = await generatePanelDraft(draftClient(), {
      description: "chart Q&A for a FHIR data platform",
      encounters: 1,
      model: "m",
    });
    expect(PanelDraftSchema.parse(draft)).toEqual(DRAFT);
  });

  it("generation messages state the synthetic-data and taxonomy rules", () => {
    const messages = buildGenerationMessages("x", 2);
    const system = messages[0]?.content ?? "";
    expect(system).toContain("synthetic");
    expect(system).toContain("hallucination");
    expect(system).toContain("{{TRANSCRIPT}}");
  });
});

describe("materializeDraft", () => {
  it("emits schema-shaped files with generated provenance tags", () => {
    const files = materializeDraft(DRAFT);

    const manifest = parse(files.get("panel.yaml") ?? "") as { checks: Record<string, unknown>[] };
    expect(manifest.checks).toHaveLength(2);
    expect(manifest.checks[1]).toMatchObject({
      type: "llm-rubric",
      prompt: "./prompts/grounding.md",
    });

    const enc = parse(files.get("encounters/card-0001/encounter.yaml") ?? "") as Record<
      string,
      unknown
    >;
    expect(enc).toMatchObject({ origin: "generated", reviewStatus: "unreviewed" });

    expect(files.get("prompts/grounding.md")).toContain("{{TRANSCRIPT}}");
    expect(files.get("encounters/card-0001/fhir.json")).toContain('"Bundle"');
  });
});
