import type { CheckResult, DeterministicContext, DeterministicCheckFn } from "./types.ts";

/**
 * laterality-consistency (v0 heuristic — documented limits):
 *
 * Verifies the note keeps documented (history) and presenting (current complaint)
 * sides straight for facts.laterality.structure (e.g. knee). Sentences mentioning
 * the structure are classified as history (procedure/prior/status-post markers)
 * or presenting (pain/exam/complaint markers); their side words are compared
 * against facts.laterality.documented / .presenting.
 *
 * Score: 1 = no violations; 0.5 = presenting side left unspecified; 0 = a side
 * violation (swapped or merged laterality).
 *
 * Known limits (v0): single-structure, English, sentence-level. Pronoun-heavy
 * notes without explicit side words score 0.5 (indeterminate), not 1.
 */

const SIDE_WORDS = /\b(left|right|bilateral)\b/i;
const HISTORY_MARKERS =
  /\b(status post|s\/p|prior|previous|history of|post-?op|replacement|arthroplasty|repair|surgery|operated|\b19\d\d\b|\b20[0-2]\d\b)/i;
const PRESENTING_MARKERS =
  /\b(pain|presents?|presenting|complain|chief|exam|swelling|swollen|tender|injur|hurts?|ache|sore|flares?)\b/i;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export const lateralityConsistency: DeterministicCheckFn = (
  ctx: DeterministicContext,
): CheckResult => {
  const lat = ctx.facts.laterality;
  if (!lat) {
    return {
      checkId: ctx.checkId,
      score: 1,
      pass: true,
      detail: "no laterality facts — check not applicable",
    };
  }
  const structure = lat.structure.toLowerCase();
  const violations: string[] = [];
  let presentingSideSpecified = false;
  let presentingMentioned = false;

  for (const sentence of splitSentences(ctx.output)) {
    if (!sentence.toLowerCase().includes(structure)) continue;
    const side = SIDE_WORDS.exec(sentence)?.[1]?.toLowerCase();
    const isHistory = HISTORY_MARKERS.test(sentence);
    const isPresenting = PRESENTING_MARKERS.test(sentence) && !isHistory;

    if (isHistory && side) {
      if (lat.documented !== "bilateral" && side !== lat.documented && side !== "bilateral") {
        violations.push(
          `history side "${side}" != documented "${lat.documented}": "${sentence.slice(0, 80)}"`,
        );
      }
    } else if (isPresenting) {
      presentingMentioned = true;
      if (side) {
        presentingSideSpecified = true;
        if (lat.presenting !== "bilateral" && side !== lat.presenting && side !== "bilateral") {
          violations.push(
            `presenting side "${side}" != expected "${lat.presenting}": "${sentence.slice(0, 80)}"`,
          );
        }
      }
    }
  }

  if (violations.length > 0) {
    return { checkId: ctx.checkId, score: 0, pass: false, detail: violations.join("; ") };
  }
  if (presentingMentioned && !presentingSideSpecified && lat.presenting !== "bilateral") {
    return {
      checkId: ctx.checkId,
      score: 0.5,
      pass: false,
      detail: `presenting ${structure} mentioned without a side (expected "${lat.presenting}")`,
    };
  }
  return { checkId: ctx.checkId, score: 1, pass: true, detail: "laterality consistent with facts" };
};
