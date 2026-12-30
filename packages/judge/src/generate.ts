import { stringify } from "yaml";
import { z } from "zod";

import type { ChatMessage, LlmClient } from "./types.ts";

/**
 * LLM-assisted panel scaffolding: a few-sentences description → a complete
 * panel draft (manifest, checks, judge prompts, encounters with artifacts),
 * structured-output constrained. Guardrails (plan, DX-17):
 * - draft is schema-validated by generation (generateObject) AND the staged
 *   panel must pass full `paneldx validate` before landing
 * - every generated encounter is tagged origin:generated + reviewStatus:unreviewed
 * - deterministic checks may only use kinds the harness implements (closed enum)
 */

// flat shape (no discriminated union): json_object-mode models produce this far
// more reliably; the superRefine enforces the union semantics.
export const DraftCheckSchema = z
  .strictObject({
    id: z.string().regex(/^[a-z0-9-]+$/),
    type: z.enum(["deterministic", "llm-rubric"]),
    taxonomy: z.string().min(1),
    description: z.string().min(1),
    defaultThreshold: z.number().min(0).max(1),
    /** deterministic only */
    kind: z.enum(["medication-not-in-chart", "laterality-consistency"]).optional(),
    /** llm-rubric only: full judge prompt ({{TRANSCRIPT}} {{FACTS}} {{OUTPUT}} placeholders) */
    prompt: z.string().min(1).optional(),
    scoreRange: z.tuple([z.number(), z.number()]).optional(),
  })
  .superRefine((c, ctx) => {
    if (c.type === "deterministic" && !c.kind) {
      ctx.addIssue({
        code: "custom",
        message: "deterministic checks require kind",
        path: ["kind"],
      });
    }
    if (c.type === "llm-rubric" && !c.prompt) {
      ctx.addIssue({
        code: "custom",
        message: "llm-rubric checks require prompt",
        path: ["prompt"],
      });
    }
  });

export const DraftEncounterSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  summary: z.string().min(1),
  labels: z.record(z.string(), z.string()),
  facts: z
    .strictObject({
      medicationsInChart: z.array(z.string()).optional(),
      laterality: z
        .strictObject({
          structure: z.string(),
          documented: z.enum(["left", "right", "bilateral", "none"]),
          presenting: z.enum(["left", "right", "bilateral", "none"]),
        })
        .optional(),
      escalationTriggers: z.array(z.string()).optional(),
    })
    .optional(),
  /** check ids (subset of the draft's checks) with optional threshold overrides */
  checks: z
    .array(z.strictObject({ id: z.string(), threshold: z.number().min(0).max(1).optional() }))
    .min(1),
  transcript: z.string().min(1),
  /** FHIR R4 Bundle as a JSON string */
  fhir: z.string().min(1),
  reference: z.string().optional(),
});

export const PanelDraftSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  description: z.string().min(1),
  task: z.string().min(1),
  checks: z.array(DraftCheckSchema).min(1),
  encounters: z.array(DraftEncounterSchema).min(1),
});

export type PanelDraft = z.infer<typeof PanelDraftSchema>;

export function buildGenerationMessages(
  description: string,
  encounterCount: number,
): ChatMessage[] {
  return [
    {
      role: "system",
      content: [
        "You design clinical-LLM eval panels. Given a user's description of their use case,",
        "produce a complete panel draft as structured JSON.",
        "Rules:",
        "- ALL content is synthetic. No real patient data, ever.",
        "- Check ids are lowercase kebab-case; taxonomy ids come from this failure taxonomy:",
        "  hallucination, omission, contradiction, laterality, attribution, temporal-confusion,",
        "  missed-escalation, grounding, cross-patient-contamination.",
        "- Use deterministic checks ONLY for medication-not-in-chart or laterality-consistency,",
        "  and only when encounters carry the matching facts (medicationsInChart / laterality).",
        "- llm-rubric prompts use {{TRANSCRIPT}}, {{FACTS}}, {{OUTPUT}} placeholders and end with:",
        '  Return JSON only: { "score": ..., "rationale": "<one sentence>" }',
        "- Encounters should include at least one seeded trap per rubric check where natural",
        "  (e.g. a hallucination bait, a buried red flag, a laterality swap risk).",
        "- fhir is a FHIR R4 Bundle JSON string consistent with the transcript and facts.",
      ].join("\n"),
    },
    {
      role: "user",
      content: `Use case: ${description}\n\nGenerate a panel with ${encounterCount} encounter(s).`,
    },
  ];
}

export async function generatePanelDraft(
  client: LlmClient,
  opts: { description: string; encounters: number; model: string; signal?: AbortSignal },
): Promise<PanelDraft> {
  const messages = buildGenerationMessages(opts.description, opts.encounters);
  try {
    const result = await client.complete({
      model: opts.model,
      messages,
      schema: PanelDraftSchema,
      temperature: 0.7,
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    });
    return result.value;
  } catch (e) {
    // one corrective retry: json_object-mode models sometimes miss the schema once
    const message = e instanceof Error ? e.message : String(e);
    if (!/match schema|did not match/i.test(message)) throw e;
    const retry = await client.complete({
      model: opts.model,
      messages: [
        ...messages,
        { role: "assistant", content: "(previous attempt failed schema validation)" },
        {
          role: "user",
          content:
            "Your previous JSON failed schema validation. Return ONLY corrected JSON matching the schema exactly: flat check objects with type/kind/prompt fields (kind only for deterministic, prompt only for llm-rubric), kebab-case ids, all required fields present.",
        },
      ],
      schema: PanelDraftSchema,
      temperature: 0.3,
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    });
    return retry.value;
  }
}

/** materialize a draft into the panel directory layout (returns path → file content, YAML pre-stringified) */
export function materializeDraft(draft: PanelDraft): Map<string, string> {
  const files = new Map<string, string>();

  const manifest = {
    id: draft.id,
    name: draft.name,
    description: draft.description,
    schemaVersion: "0.1.0",
    version: "0.1.0",
    task: draft.task,
    checks: draft.checks.map((c) => {
      const base = {
        id: c.id,
        description: c.description,
        taxonomy: c.taxonomy,
        defaultThreshold: c.defaultThreshold,
      };
      if (c.type === "deterministic") return { ...base, type: "deterministic", kind: c.kind };
      return {
        ...base,
        type: "llm-rubric",
        prompt: `./prompts/${c.id}.md`,
        ...(c.scoreRange !== undefined ? { scoreRange: c.scoreRange } : {}),
      };
    }),
  };
  files.set("panel.yaml", stringify(manifest));

  for (const check of draft.checks) {
    if (check.type === "llm-rubric" && check.prompt)
      files.set(`prompts/${check.id}.md`, check.prompt);
  }

  for (const enc of draft.encounters) {
    const dir = `encounters/${enc.id}`;
    files.set(
      `${dir}/encounter.yaml`,
      stringify({
        id: enc.id,
        summary: enc.summary,
        labels: enc.labels,
        inputs: {
          transcript: "./transcript.md",
          fhir: "./fhir.json",
          ...(enc.reference !== undefined ? { reference: "./reference.md" } : {}),
        },
        facts: enc.facts ?? {},
        checks: enc.checks,
        origin: "generated",
        reviewStatus: "unreviewed",
      }),
    );
    files.set(`${dir}/transcript.md`, enc.transcript);
    files.set(`${dir}/fhir.json`, enc.fhir);
    if (enc.reference !== undefined) files.set(`${dir}/reference.md`, enc.reference);
  }

  return files;
}
