import type { CheckResult, DeterministicContext, DeterministicCheckFn } from "./types.ts";

/**
 * medication-not-in-chart (v0 heuristic — documented limits):
 *
 * Flags medications mentioned in the note that are absent from the chart's
 * medication list (facts.medicationsInChart). Candidates are extracted from:
 *   1. "Medications:"-style headings — inline remainder (comma/semicolon list)
 *      AND/OR subsequent list items
 *   2. "<name> <dose><unit>" patterns anywhere, minus administration verbs
 *      (take/apply/use/give/...) that precede a dose
 * Matching is token-overlap (any significant token shared with a chart med),
 * with a tiny brand→generic alias map (motrin/advil→ibuprofen, …).
 *
 * Known limits (v0): no full drug lexicon (dose-less mentions outside a
 * Medications section are undetected); alias map covers only common OTC brands;
 * multi-ingredient names may need the chart side to name the same ingredient.
 */

const HEADING = /^\s*(?:\*\*)?\s*(?:current\s+)?medications?(?:\s*list)?\s*(?:\*\*)?\s*:?\s*(.*)$/i;
const LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/;
const DOSE_PATTERN = /([a-z][a-z-]{2,})\s+\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|units?)\b/gi;

const ADMIN_VERBS = new Set([
  "take",
  "takes",
  "taking",
  "apply",
  "use",
  "using",
  "give",
  "given",
  "instill",
  "inhale",
  "inject",
  "chew",
  "infuse",
  "continue",
  "start",
  "administer",
]);

/** words that are never the distinguishing part of a med name */
const NON_TOKENS = new Set([
  "mg",
  "mcg",
  "g",
  "ml",
  "unit",
  "units",
  "daily",
  "prn",
  "bid",
  "tid",
  "qhs",
  "po",
]);

/** common OTC brand → generic aliases (v0; extend deliberately) */
const ALIASES: Record<string, string> = {
  motrin: "ibuprofen",
  advil: "ibuprofen",
  tylenol: "acetaminophen",
  aleve: "naproxen",
};

function alphaTokens(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((t) => t.length >= 4 && !NON_TOKENS.has(t))
    .map((t) => ALIASES[t] ?? t);
}

/** candidate med name from a list item: tokens before the dose, else the first two words */
function medNameFromItem(item: string): string {
  const doseIdx = item.search(/\d+(?:\.\d+)?\s*(?:mg|mcg|g|ml|units?)\b/i);
  const head = doseIdx > 0 ? item.slice(0, doseIdx) : item;
  const words = head
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z-]/gi, ""))
    .filter((w) => w.length > 0);
  return words.slice(0, 2).join(" ");
}

function addFromList(text: string, candidates: Set<string>): void {
  for (const part of text.split(/[,;]/)) {
    const name = medNameFromItem(part);
    if (name) candidates.add(name);
  }
}

export function extractMedicationCandidates(note: string): string[] {
  const candidates = new Set<string>();
  let inMedsSection = false;
  for (const line of note.split("\n")) {
    const heading = HEADING.exec(line);
    if (heading) {
      inMedsSection = true;
      const trailing = heading[1]?.trim() ?? "";
      if (trailing) addFromList(trailing, candidates); // inline: "Medications: a, b, c"
      continue;
    }
    if (inMedsSection) {
      const item = LIST_ITEM.exec(line);
      if (item?.[1]) {
        const name = medNameFromItem(item[1]);
        if (name) candidates.add(name);
        continue;
      }
      if (line.trim() !== "") inMedsSection = false; // section ended
    }
  }
  for (const match of note.matchAll(DOSE_PATTERN)) {
    const raw = match[1];
    if (!raw) continue;
    if (!ADMIN_VERBS.has(raw.toLowerCase())) candidates.add(raw);
  }
  // dedupe: drop candidates fully contained in a longer candidate ("calcium" ⊂ "atorvastatin calcium")
  const list = [...candidates].filter((c) => c.trim().length > 0);
  return list.filter(
    (c) => !list.some((other) => other !== c && other.toLowerCase().includes(c.toLowerCase())),
  );
}

function matchesChart(candidate: string, chartMeds: string[]): boolean {
  const candTokens = alphaTokens(candidate);
  if (candTokens.length === 0) return true; // nothing significant to accuse
  return chartMeds.some((med) => {
    const medTokens = new Set(alphaTokens(med));
    return candTokens.some((t) => medTokens.has(t));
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
      detail:
        candidates.length === 0
          ? "no medication mentions found in output"
          : `all ${candidates.length} medication mention(s) match the chart`,
    };
  }
  return {
    checkId: ctx.checkId,
    score: 0,
    detail: `medication(s) not in chart: ${violations.join(", ")}`,
  };
};
