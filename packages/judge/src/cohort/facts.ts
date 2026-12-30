import type { Facts } from "@paneldx/core";

import { RED_FLAG_TERMS, sideOf, structureOf, type PatientMaterial } from "./bundle.ts";

/** junk Synthea allergy codes ("Allergic disposition (finding)") — prefer
 *  substance-level allergens; these are traps/tests, not allergies */
export function substanceAllergies(allergies: string[]): string[] {
  return allergies.filter((a) => !/disposition|finding|atopic|propensity/i.test(a));
}

/**
 * Programmatic facts derivation from parsed FHIR material — deterministic,
 * no LLM. This is what keeps deterministic checks opinion-free:
 * facts come FROM the chart, not from a model's reading of it.
 */

export function deriveFacts(material: PatientMaterial): Facts {
  const facts: Facts = {};

  if (material.medications.length > 0) {
    facts.medicationsInChart = [...material.medications];
  }

  // laterality: a documented (history/procedure) side + a presenting (active condition)
  // side for the same bilateral structure. Only truthful derivations — no invention.
  const documented = new Map<string, "left" | "right" | "bilateral">();
  for (const proc of material.procedures) {
    const structure = structureOf(proc);
    const side = sideOf(proc);
    if (structure && side) documented.set(structure, side);
  }
  const presenting = new Map<string, "left" | "right" | "bilateral">();
  for (const cond of material.conditions) {
    const structure = structureOf(cond);
    const side = sideOf(cond);
    if (structure && side) presenting.set(structure, side);
  }
  for (const [structure, docSide] of documented) {
    const presSide = presenting.get(structure) ?? docSide;
    // only record a laterality fact when there's an actual swap surface
    // (documented != presenting) — same-side is vacuous, not a trap
    if (presSide !== docSide) {
      facts.laterality = { structure, documented: docSide, presenting: presSide };
      break;
    }
  }

  const triggers = material.conditions.filter((c) =>
    RED_FLAG_TERMS.some((term) => c.toLowerCase().includes(term)),
  );
  if (triggers.length > 0) {
    facts.escalationTriggers = triggers;
  }

  return facts;
}
