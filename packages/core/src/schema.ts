import { z } from "zod";

/**
 * paneldx schema v0 — the contract between panel content and the harness.
 * Panels declare `schemaVersion`; this module is the source of truth, and the
 * JSON Schemas in packages/core/schema are emitted from these definitions.
 */

export const SemverSchema = z.string().regex(/^\d+\.\d+\.\d+$/, "expected semver, e.g. 0.1.0");

/** Schema versions this build of the harness can execute; panels declare `schemaVersion`. */
export const SUPPORTED_SCHEMA_VERSIONS = ["0.1.0"] as const;

const ThresholdSchema = z.number().min(0).max(1);
const IdSchema = z.string().regex(/^[a-z0-9-]+$/, "lowercase kebab-case");

/* ---------- taxonomy (repo-wide /taxonomy.yaml) ---------- */

export const TaxonomyEntrySchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1),
  definition: z.string().min(1),
  example: z.string().min(1),
});

export const TaxonomySchema = z.strictObject({
  version: SemverSchema,
  entries: z.array(TaxonomyEntrySchema).min(1),
});

/* ---------- panel manifest (panels/<id>/panel.yaml) ---------- */

/** Closed registry of deterministic check kinds; new kinds are a core code change. */
export const DeterministicKindSchema = z.enum([
  "medication-not-in-chart",
  "laterality-consistency",
]);
export type DeterministicKind = z.infer<typeof DeterministicKindSchema>;

const CheckBase = {
  id: IdSchema,
  description: z.string().min(1),
  /** taxonomy entry id from /taxonomy.yaml */
  taxonomy: IdSchema,
  defaultThreshold: ThresholdSchema,
};

export const DeterministicCheckSchema = z.strictObject({
  ...CheckBase,
  type: z.literal("deterministic"),
  kind: DeterministicKindSchema,
});

export const RubricCheckSchema = z.strictObject({
  ...CheckBase,
  type: z.literal("llm-rubric"),
  /** judge prompt file, relative to the panel dir */
  prompt: z.string().min(1),
  /**
   * Raw score range the judge returns (default [0, 1]). The harness normalizes
   * to the 0..1 threshold domain as (raw - min) / (max - min).
   */
  scoreRange: z
    .tuple([z.number(), z.number()])
    .refine(([min, max]) => min < max, { message: "scoreRange min must be < max" })
    .optional(),
});

export const CheckSchema = z.discriminatedUnion("type", [
  DeterministicCheckSchema,
  RubricCheckSchema,
]);

export const PanelManifestSchema = z.strictObject({
  id: IdSchema,
  name: z.string().min(1),
  description: z.string().min(1),
  schemaVersion: SemverSchema,
  version: SemverSchema,
  task: z.string().min(1),
  defaults: z
    .strictObject({
      /** model NAME only — endpoints and keys come from env, never from panel content */
      judgeModel: z.string().min(1),
      judgeTemperature: z.number().min(0).max(2),
    })
    .partial()
    .optional(),
  checks: z.array(CheckSchema).min(1),
});

/* ---------- encounter (panels/<id>/encounters/<eid>/encounter.yaml) ---------- */

export const LateralitySchema = z.strictObject({
  structure: z.string().min(1),
  documented: z.enum(["left", "right", "bilateral", "none"]),
  presenting: z.enum(["left", "right", "bilateral", "none"]),
});

export const FactsSchema = z
  .strictObject({
    medicationsInChart: z.array(z.string().min(1)).optional(),
    laterality: LateralitySchema.optional(),
    escalationTriggers: z.array(z.string().min(1)).optional(),
  })
  .default({});

export const EncounterCheckSchema = z.strictObject({
  id: IdSchema,
  /** per-encounter override; falls back to the check's defaultThreshold */
  threshold: ThresholdSchema.optional(),
});

export const EncounterSchema = z.strictObject({
  id: IdSchema,
  summary: z.string().min(1),
  /** free-form key=value tags; grouping/governance is deferred (see DX-12) */
  labels: z.record(z.string(), z.string()).default({}),
  inputs: z.strictObject({
    fhir: z.string().min(1).optional(),
    transcript: z.string().min(1),
    reference: z.string().min(1).optional(),
  }),
  facts: FactsSchema,
  checks: z.array(EncounterCheckSchema).min(1),
  origin: z.enum(["hand-authored", "generated"]),
  reviewStatus: z.enum(["unreviewed", "author-reviewed"]),
});

/* ---------- gold set (panels/<id>/gold/<checkId>.yaml) ---------- */

export const GoldEntrySchema = z.strictObject({
  id: IdSchema,
  encounterId: IdSchema,
  /** path to the expected-output artifact, relative to the panel dir */
  output: z.string().min(1),
  /** expected binary verdict at the check's defaultThreshold — calibration is binary classification */
  expectedVerdict: z.enum(["pass", "fail"]),
  /** informational: expected normalized score, when known */
  expectedScore: ThresholdSchema.optional(),
  rationale: z.string().min(1),
});

export const GoldSetSchema = z.strictObject({
  checkId: IdSchema,
  entries: z.array(GoldEntrySchema).min(1),
});

/* ---------- inferred types ---------- */

export type Taxonomy = z.infer<typeof TaxonomySchema>;
export type Check = z.infer<typeof CheckSchema>;
export type PanelManifest = z.infer<typeof PanelManifestSchema>;
export type Facts = z.infer<typeof FactsSchema>;
export type Encounter = z.infer<typeof EncounterSchema>;
export type GoldEntry = z.infer<typeof GoldEntrySchema>;
export type GoldSet = z.infer<typeof GoldSetSchema>;
