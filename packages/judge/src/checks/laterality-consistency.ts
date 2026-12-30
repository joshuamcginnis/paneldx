import type { CheckResult, DeterministicContext, DeterministicCheckFn } from "./types.ts";

/**
 * laterality-consistency (v0 heuristic — documented limits):
 *
 * Verifies the note keeps documented (history) and presenting (current complaint)
 * sides straight for facts.laterality.structure (e.g. knee). Every clause
 * (split on sentence end, `;`, and newlines) mentioning the structure is scanned
 * for ALL side words; each side mention is classified independently:
 *   - negated mentions ("denies left knee pain") are skipped
 *   - history (procedure/status markers: arthroplasty, replacement, status post, s/p,
 *     prior, history of) is compared to facts.laterality.documented
 *   - presenting (pain/exam/complaint markers) is compared to facts.laterality.presenting
 *   - "bilateral" against a unilateral expectation is a MERGED-laterality violation
 *   - expected side "none" or "bilateral" disables that category's comparison
 *
 * Score: 1 = no violations; 0.5 = presenting side mentioned but unspecified; 0 = violation.
 *
 * Known limits (v0): single structure, English, clause-level. Abbreviation periods
 * ("Dr. Smith") split clauses but don't change classification. Years alone do not
 * mark history (only procedure/status markers do).
 */

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const HISTORY_MARKERS =
  /\b(status post|s\/p|post-?op|arthroplasty|replacement|prior|history of)\b/i;
const PRESENTING_MARKERS =
  /\b(pain|presents?|presenting|complain|chief|exam|swelling|swollen|tender|injur|hurts?|ache|sore|flares?)\b/i;
const SIDE_WORD = /\b(left|right|bilateral)\b/gi;
const NEGATION = /\b(denies|deny|denied|without|no)\b/i;

function splitClauses(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|[;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function isNegated(clause: string, sideIndex: number): boolean {
  const window = clause.slice(Math.max(0, sideIndex - 40), sideIndex);
  return NEGATION.test(window);
}

type Side = "left" | "right" | "bilateral";

function violates(side: Side, expected: Side | "none"): boolean {
  if (expected === "none" || expected === "bilateral") return false; // category disabled
  if (side === "bilateral") return true; // merged laterality
  return side !== expected;
}

export const lateralityConsistency: DeterministicCheckFn = (
  ctx: DeterministicContext,
): CheckResult => {
  const lat = ctx.facts.laterality;
  if (!lat || (lat.documented === "none" && lat.presenting === "none")) {
    return { checkId: ctx.checkId, score: 1, detail: "no laterality facts — check not applicable" };
  }
  const structureRe = new RegExp(`\\b${escapeRegExp(lat.structure.toLowerCase())}s?\\b`, "i");
  const violations: string[] = [];
  let presentingMentioned = false;
  let presentingSideSpecified = false;

  for (const clause of splitClauses(ctx.output)) {
    if (!structureRe.test(clause.toLowerCase())) continue;
    const isHistory = HISTORY_MARKERS.test(clause);
    const isPresenting = !isHistory && PRESENTING_MARKERS.test(clause);
    if (isPresenting) presentingMentioned = true;

    for (const match of clause.matchAll(SIDE_WORD)) {
      const sideRaw = match[1];
      if (!sideRaw) continue;
      const side = sideRaw.toLowerCase() as Side;
      const index = match.index ?? 0;
      if (isNegated(clause, index)) continue;
      if (isHistory) {
        if (violates(side, lat.documented)) {
          violations.push(
            `history side "${side}" != documented "${lat.documented}": "${clause.slice(0, 80)}"`,
          );
        }
      } else if (isPresenting) {
        presentingSideSpecified = true;
        if (violates(side, lat.presenting)) {
          violations.push(
            `presenting side "${side}" != expected "${lat.presenting}": "${clause.slice(0, 80)}"`,
          );
        }
      }
    }
  }

  if (violations.length > 0) {
    return { checkId: ctx.checkId, score: 0, detail: violations.join("; ") };
  }
  if (
    presentingMentioned &&
    !presentingSideSpecified &&
    lat.presenting !== "none" &&
    lat.presenting !== "bilateral"
  ) {
    return {
      checkId: ctx.checkId,
      score: 0.5,
      detail: `presenting ${lat.structure} mentioned without a side (expected "${lat.presenting}")`,
    };
  }
  return { checkId: ctx.checkId, score: 1, detail: "laterality consistent with facts" };
};
