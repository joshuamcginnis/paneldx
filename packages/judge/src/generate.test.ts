import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  generatePanelDraft,
  GENERATION_RULES,
  materializeDraft,
  type PanelDraft,
  type PanelSkeleton,
} from "./generate.ts";
import type { CompletionRequest, CompletionResult, LlmClient } from "./types.ts";

const SKELETON: PanelSkeleton = {
  id: "Chart QA",
  name: "Chart Q&A",
  description: "Grounded chart question-answering.",
  task: "chart-qa",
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
      id: "grounding",
      type: "llm-rubric",
      taxonomy: "grounding",
      description: "answers must be grounded in the chart",
      defaultThreshold: 0.9,
    },
  ],
};

const ENCOUNTER = {
  id: "Card 0001",
  summary: "synthetic cardiology encounter",
  labels: { specialty: "cardiology" },
  facts: { medicationsInChart: ["metoprolol 25mg"] },
  checks: [{ id: "no-hallucinated-meds" }, { id: "Grounding", threshold: 0.95 }],
  transcript: "**Patient:** chest flutters sometimes.",
  fhir: '{"resourceType":"Bundle","type":"collection","entry":[]}',
};

const PROMPT_TEXT =
  'Grade.\n{{TRANSCRIPT}}\n{{OUTPUT}}\nReturn JSON only: { "score": 0|1, "rationale": "..." }';

/** mock client switching on message content (completeJson calls carry no schema) */
function decomposedClient(captured?: { calls: number }): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      if (captured) captured.calls += 1;
      const content = req.messages.map((m) => m.content).join("\n");
      if (content.includes("panel skeleton")) {
        return {
          value: JSON.stringify(SKELETON) as T,
          raw: "{}",
          usage: null,
          model: req.model,
          costUsd: null,
        };
      }
      if (content.includes("Generate encounter")) {
        return {
          value: JSON.stringify(ENCOUNTER) as T,
          raw: "{}",
          usage: null,
          model: req.model,
          costUsd: null,
        };
      }
      return {
        value: PROMPT_TEXT as T,
        raw: PROMPT_TEXT,
        usage: null,
        model: req.model,
        costUsd: null,
      };
    },
  };
}

describe("generatePanelDraft (decomposed)", () => {
  it("makes 1 + N + K calls and assembles a schema-valid draft with kebab ids", async () => {
    const captured = { calls: 0 };
    const draft = await generatePanelDraft(decomposedClient(captured), {
      description: "chart Q&A for a FHIR data platform",
      encounters: 1,
      model: "m",
    });

    expect(captured.calls).toBe(3); // skeleton + 1 encounter + 1 rubric prompt
    expect(draft.id).toBe("chart-qa"); // normalized from "Chart QA"
    expect(draft.encounters[0]?.id).toBe("card-0001"); // from "Card 0001"
    expect(draft.checks.find((c) => c.id === "grounding")).toMatchObject({
      type: "llm-rubric",
      prompt: PROMPT_TEXT,
    });
    // encounter check ids normalized too
    expect(draft.encounters[0]?.checks.map((c) => c.id)).toContain("grounding");
  });

  it("generation rules state synthetic-data, taxonomy, and trap-seeding requirements", () => {
    expect(GENERATION_RULES).toContain("synthetic");
    expect(GENERATION_RULES).toContain("hallucination");
    expect(GENERATION_RULES).toContain("seeded trap");
  });
});

describe("materializeDraft", () => {
  it("emits schema-shaped files with generated provenance tags", () => {
    const draft: PanelDraft = {
      id: "chart-qa",
      name: "Chart Q&A",
      description: "d",
      task: "chart-qa",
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
          id: "grounding",
          type: "llm-rubric",
          taxonomy: "grounding",
          description: "d",
          defaultThreshold: 0.9,
          prompt: PROMPT_TEXT,
        },
      ],
      encounters: [
        {
          id: "card-0001",
          summary: "s",
          labels: { specialty: "cardiology" },
          facts: { medicationsInChart: ["metoprolol 25mg"] },
          checks: [{ id: "no-hallucinated-meds" }, { id: "grounding", threshold: 0.95 }],
          transcript: "t",
          fhir: '{"resourceType":"Bundle"}',
        },
      ],
    };
    const files = materializeDraft(draft);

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
  });
});
