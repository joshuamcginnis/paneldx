/**
 * Parse Synthea FHIR R4 bundles into patient material for selection and
 * facts derivation. Synthea emits one Bundle JSON per patient; we extract
 * the text-level clinical surface (conditions, meds, procedures, allergies).
 */

export type PatientMaterial = {
  id: string;
  name: string;
  gender: string;
  birthDate: string;
  conditions: string[];
  medications: string[];
  procedures: string[];
  allergies: string[];
  /** source bundle filename (Synthea names files <name>_<uuid>.json — NOT Patient.id) */
  sourceFile?: string;
};

type FhirEntry = {
  resource?: {
    resourceType?: string;
    id?: string;
    code?: { text?: string };
    medicationCodeableConcept?: { text?: string };
    name?: { given?: string[]; family?: string }[];
    gender?: string;
    birthDate?: string;
    clinicalStatus?: { text?: string };
  };
};

/** Synthea emits one MedicationRequest per FILL — dedupe by normalized text so
 *  polypharmacy scoring and facts reflect unique drugs, not refill count */
function dedupeTexts(texts: string[]): string[] {
  const seen = new Map<string, string>();
  for (const t of texts) {
    const key = t.toLowerCase().replace(/\s+/g, " ").trim();
    if (!seen.has(key)) seen.set(key, t);
  }
  return [...seen.values()];
}

export function parseBundle(json: unknown): PatientMaterial {
  const entries = ((json as { entry?: FhirEntry[] }).entry ?? []).map((e) => e.resource ?? {});
  const patient = entries.find((r) => r.resourceType === "Patient");
  const name0 = patient?.name?.[0];
  return {
    id: patient?.id ?? "unknown",
    name: name0 ? [...(name0.given ?? []), name0.family ?? ""].join(" ").trim() : "unknown",
    gender: patient?.gender ?? "unknown",
    birthDate: patient?.birthDate ?? "",
    conditions: entries
      .filter((r) => r.resourceType === "Condition")
      .map((r) => r.code?.text ?? "")
      .filter(Boolean),
    medications: dedupeTexts(
      entries
        .filter((r) => r.resourceType === "MedicationRequest")
        .map((r) => r.medicationCodeableConcept?.text ?? "")
        .filter(Boolean),
    ),
    procedures: entries
      .filter((r) => r.resourceType === "Procedure")
      .map((r) => r.code?.text ?? "")
      .filter(Boolean),
    allergies: entries
      .filter((r) => r.resourceType === "AllergyIntolerance")
      .map((r) => r.code?.text ?? "")
      .filter(Boolean),
  };
}

export const BILATERAL_STRUCTURES = [
  "knee",
  "hip",
  "shoulder",
  "eye",
  "ear",
  "kidney",
  "lung",
  "wrist",
  "ankle",
  "elbow",
  "hand",
  "foot",
] as const;

export const RED_FLAG_TERMS = [
  "chest pain",
  "chest pressure",
  "angina",
  "myocardial",
  "stroke",
  "transient ischemic",
  "sepsis",
  "suicide",
  "suicidal",
  "gastrointestinal bleed",
  "anaphylaxis",
  "pulmonary embolism",
  "respiratory failure",
] as const;

export function sideOf(text: string): "left" | "right" | "bilateral" | undefined {
  const lower = text.toLowerCase();
  if (/\bbilateral\b/.test(lower)) return "bilateral";
  if (/\bleft\b/.test(lower)) return "left";
  if (/\bright\b/.test(lower)) return "right";
  return undefined;
}

export function structureOf(text: string): string | undefined {
  const lower = text.toLowerCase();
  return BILATERAL_STRUCTURES.find((s) => new RegExp(`\\b${s}s?\\b`).test(lower));
}
