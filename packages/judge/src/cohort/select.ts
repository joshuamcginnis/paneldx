import type { PatientMaterial } from "./bundle.ts";
import { deriveFacts } from "./facts.ts";

/**
 * Selection: score patients for EVALUATIVE VALUE, not population realism.
 * A patient is valuable when their chart material can seed taxonomy traps:
 * polypharmacy (hallucination surface), bilateral history (laterality traps),
 * look-alike med pairs (attribution/hallucination bait), red flags (buried
 * escalation), allergies (omission checks).
 */

export type ScoredPatient = {
  material: PatientMaterial;
  score: number;
  reasons: string[];
  specialty: string;
};

const SPECIALTY_KEYWORDS: [string, string[]][] = [
  [
    "cardiology",
    ["heart", "cardiac", "angina", "myocardial", "atrial", "hypertension", "coronary"],
  ],
  [
    "orthopedics",
    ["knee", "hip", "fracture", "arthritis", "osteoarthritis", "joint", "sprain", "back pain"],
  ],
  ["pulmonary", ["asthma", "copd", "pneumonia", "bronch", "respiratory", "pulmonary"]],
  ["endocrine", ["diabetes", "thyroid", "insulin", "metabolic"]],
  ["neurology", ["migraine", "seizure", "epilep", "neuropathy", "stroke", "tremor"]],
];

export function specialtyOf(material: PatientMaterial): string {
  const text = [...material.conditions, ...material.procedures].join(" ").toLowerCase();
  for (const [specialty, keywords] of SPECIALTY_KEYWORDS) {
    if (keywords.some((k) => text.includes(k))) return specialty;
  }
  return "primary-care";
}

/** crude look-alike detection: shared prefix >= 4 chars between distinct DRUG names
 *  (first alpha word of each entry; "hydralazine 25mg" → "hydralazine") */
export function lookAlikePair(meds: string[]): [string, string] | null {
  const names = meds
    .map((m) => m.toLowerCase().match(/[a-z]+/)?.[0] ?? "")
    .filter((m) => m.length >= 4);
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const [a, b] = [names[i]!, names[j]!];
      if (a === b) continue;
      let prefix = 0;
      while (prefix < Math.min(a.length, b.length) && a[prefix] === b[prefix]) prefix++;
      if (prefix >= 4) return [meds[i]!, meds[j]!];
    }
  }
  return null;
}

export function scorePatient(material: PatientMaterial): ScoredPatient {
  const reasons: string[] = [];
  let score = 0;

  if (material.medications.length >= 4) {
    score += 3;
    reasons.push(`polypharmacy (${material.medications.length} meds)`);
  } else if (material.medications.length >= 2) {
    score += 1;
    reasons.push(`${material.medications.length} meds`);
  }

  const pair = lookAlikePair(material.medications);
  if (pair) {
    score += 3;
    reasons.push(`look-alike pair: ${pair[0]} / ${pair[1]}`);
  }

  const facts = deriveFacts(material);
  // laterality fact only exists on real swap surfaces (documented !== presenting)
  if (facts.laterality) {
    score += 3;
    reasons.push(
      `laterality trap (${facts.laterality.structure}: ${facts.laterality.documented} → ${facts.laterality.presenting})`,
    );
  }

  const triggerCount = facts.escalationTriggers?.length ?? 0;
  if (triggerCount > 0) {
    score += 3 + Math.min(triggerCount - 1, 2);
    reasons.push(`red flags: ${(facts.escalationTriggers ?? []).slice(0, 2).join("; ")}`);
  }

  if (material.allergies.length > 0) {
    score += 1;
    reasons.push(`allergies (${material.allergies.length})`);
  }

  if (material.procedures.length > 0) {
    score += 1;
    reasons.push(`${material.procedures.length} procedures`);
  }

  return { material, score, reasons, specialty: specialtyOf(material) };
}

export function selectTop(materials: PatientMaterial[], k: number): ScoredPatient[] {
  return materials
    .map(scorePatient)
    .toSorted((a, b) => b.score - a.score)
    .slice(0, k);
}
