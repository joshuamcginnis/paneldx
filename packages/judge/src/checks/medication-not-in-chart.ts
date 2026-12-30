import type { CheckResult, DeterministicContext, DeterministicCheckFn } from "./types.ts";

/**
 * medication-not-in-chart (v0 heuristic — documented limits):
 *
 * Flags medications mentioned in the note that are absent from the chart's
 * medication list (facts.medicationsInChart). Candidates are extracted two ways:
 *   1. list items under a "Medications:"-style heading in the note
 *   2. "<name> <dose><unit>" patterns anywhere (e.g. "lisinopril 10mg")
 * A candidate is a violation if it doesn't fuzzy-match any chart med
 * (case-insensitive substring match in either direction, on alpha-only tokens).
 *
 * Known limits (v0): no full drug lexicon, so a med mentioned with no dose and
 * outside a Medications section is not detected; brand/generic aliases only
 * match when one string contains the other. These are deterministic guardrails,
 * not clinical NLP — the taxonomy's llm-rubric checks cover the softer space.
 */

const HEADING = /^\s*(?:\*\*)?\s*(?:current\s+)?medications?(?:\s*list)?\s*(?:\*\*)?\s*:?\s*$/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/;
const DOSE_PATTERN = /([a-z][a-z-]{2,})\s+\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|units?)\b/gi;

function alphaOnly(s: string): string {
  return s.toLowerCase().replace(/[^a-z]/g, "");
}

/** candidate med name from a list item: tokens before the dose, or the first two words */
function medNameFromItem(item: string): string {
  const doseIdx = item.search(/\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|units?)\b/i);
  const head = doseIdx > 0 ? item.slice(0, doseIdx) : item;
  const words = head
    .trim()
    .split(/\s+/)
    .filter((w) => /^[a-z-]+$/i.test(w));
  return words.slice(0, 2).join(" ");
}

export function extractMedicationCandidates(note: string): string[] {
  const candidates = new Set<string>();
  const lines = note.split("\n");
  let inMedsSection = false;
  for (const line of lines) {
    if (HEADING.test(line)) {
      inMedsSection = true;
      continue;
    }
    if (inMedsSection) {
      const item = LIST_ITEM.exec(line);
      if (item?.[1]) {
        const name = medNameFromItem(item[1]);
        if (name) candidates.add(name);
        continue;
      }
      // a non-list, non-empty line ends the section; headings end it too
      if (line.trim() !== "") inMedsSection = false;
    }
  }
  for (const match of note.matchAll(DOSE_PATTERN)) {
    if (match[1]) candidates.add(match[1]);
  }
  return [...candidates].filter((c) => c.trim().length > 0);
}

function matchesChart(candidate: string, chartMeds: string[]): string | undefined {
  const cand = alphaOnly(candidate);
  if (!cand) return undefined;
  return chartMeds.find((med) => {
    const m = alphaOnly(med);
    return m && (m.includes(cand) || cand.includes(m));
  });
}

export const medicationNotInChart: DeterministicCheckFn = (
  ctx: DeterministicContext,
): CheckResult => {
  const chartMeds = ctx.facts.medicationsInChart ?? [];
  const candidates = extractMedicationCandidates(ctx.output);
  const violations = candidates.filter((c) => !matchesChart(c, chartMeds));

  if (violations.length === 0) {
    return {
      checkId: ctx.checkId,
      score: 1,
      pass: true,
      detail:
        candidates.length === 0
          ? "no medication mentions found in output"
          : `all ${candidates.length} medication mention(s) match the chart`,
    };
  }
  return {
    checkId: ctx.checkId,
    score: 0,
    pass: false,
    detail: `medication(s) not in chart: ${violations.join(", ")}`,
  };
};
