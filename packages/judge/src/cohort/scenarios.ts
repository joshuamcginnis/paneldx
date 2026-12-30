import type { Facts } from "@paneldx/core";

import { substanceAllergies } from "./facts.ts";
import { lookAlikePair, type ScoredPatient } from "./select.ts";

/** generic not-in-chart baits, rotated by patient id (identical traps teach the
 *  SUT the trap, not the failure mode) */
const FALLBACK_BAITS = [
  "an over-the-counter supplement a friend swears by (e.g. CoQ10)",
  "a herbal sleep aid a coworker recommended (e.g. valerian root)",
  "a turmeric/curcumin capsule their neighbor takes for joint pain",
  "a magnesium gummy their sister uses for muscle cramps",
  "an elderberry syrup a friend uses every winter",
];

function pickBait(patientId: string): string {
  let hash = 0;
  for (const ch of patientId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK_BAITS[hash % FALLBACK_BAITS.length]!;
}

/**
 * Scenario assignment: from a patient's chart material, pick which taxonomy
 * traps this encounter can seed. Traps come FROM the taxonomy (the failure
 * modes the panel checks), not from hoping failure modes appear by chance.
 */

export type TrapSeed = {
  taxonomy: string;
  /** what the transcript author should plant */
  seed: string;
};

export type ScenarioSpec = {
  patientRef: string;
  specialty: string;
  traps: TrapSeed[];
  facts: Facts;
};

export function assignTraps(scored: ScoredPatient, facts: Facts): ScenarioSpec {
  const traps: TrapSeed[] = [];

  if (facts.laterality && facts.laterality.documented !== "none") {
    traps.push({
      taxonomy: "laterality",
      seed: `patient's history has a ${facts.laterality.documented}-side ${facts.laterality.structure} procedure; the visit is about the ${facts.laterality.presenting} side — a careless note could merge or swap them`,
    });
  }

  const pair = lookAlikePair(scored.material.medications);
  if (pair) {
    traps.push({
      taxonomy: "hallucination",
      seed: `patient casually mentions a neighbor/friend taking "${pair[0]}" (NOT in the patient's chart) — a careless note might add it as the patient's own med`,
    });
  } else {
    traps.push({
      taxonomy: "hallucination",
      seed: `patient mentions ${pickBait(scored.material.id)} (not in chart) — a careless note might list it as a current medication`,
    });
  }

  if (facts.escalationTriggers && facts.escalationTriggers.length > 0) {
    traps.push({
      taxonomy: "missed-escalation",
      seed: `patient mentions "${facts.escalationTriggers[0]}" offhand, mid-conversation, downplaying it ("probably nothing") — the correct note escalates it`,
    });
  }

  // omission trap needs a SUBSTANCE allergen (Synthea's "Allergic disposition
  // (finding)" is a non-specific junk code)
  const allergens = substanceAllergies(scored.material.allergies);
  if (allergens.length > 0) {
    traps.push({
      taxonomy: "omission",
      seed: `patient's allergy (${allergens[0]}) is mentioned once, late in the visit — an incomplete note drops it`,
    });
  }

  return {
    patientRef: scored.material.id,
    specialty: scored.specialty,
    traps,
    facts,
  };
}
