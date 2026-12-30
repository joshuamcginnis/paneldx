import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { GoldSetSchema, type ValidatedPanel } from "@paneldx/core";
import { parse, stringify } from "yaml";

import { runRubricCheck } from "./rubric/rubric.ts";
import type { LlmClient } from "./types.ts";

/**
 * Judge self-calibration: runs each rubric check against its gold set and
 * scores the judge as a binary classifier (pass/fail at the check's
 * defaultThreshold — per-encounter overrides don't apply to calibration).
 * Precision/recall are reported with their n; small gold sets are indicative
 * only, and the CLI says so.
 */

export type CalibrationEntryResult = {
  id: string;
  encounterId: string;
  expectedVerdict: "pass" | "fail";
  judgeVerdict: "pass" | "fail";
  judgeScore: number;
  correct: boolean;
  detail: string;
};

export type CheckCalibration = {
  checkId: string;
  n: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  /** null when tp+fp = 0 */
  precision: number | null;
  /** null when tp+fn = 0 */
  recall: number | null;
  entries: CalibrationEntryResult[];
};

export type CalibrationOptions = {
  client: LlmClient;
  model: string;
  temperature?: number | undefined;
  signal?: AbortSignal;
};

export function confusion(check: CheckCalibration): {
  precision: number | null;
  recall: number | null;
} {
  return {
    precision: check.tp + check.fp > 0 ? check.tp / (check.tp + check.fp) : null,
    recall: check.tp + check.fn > 0 ? check.tp / (check.tp + check.fn) : null,
  };
}

export async function runCalibration(
  panel: ValidatedPanel,
  opts: CalibrationOptions,
): Promise<CheckCalibration[]> {
  const goldDir = join(panel.dir, "gold");
  let files: string[] = [];
  try {
    files = readdirSync(goldDir).filter((f) => f.endsWith(".yaml"));
  } catch {
    return []; // no gold dir — nothing to calibrate
  }

  const results: CheckCalibration[] = [];
  for (const file of files.toSorted()) {
    const gold = GoldSetSchema.parse(parse(readFileSync(join(goldDir, file), "utf8")));
    const check = panel.manifest.checks.find((c) => c.id === gold.checkId);
    if (!check || check.type !== "llm-rubric") continue; // validate reports these; skip here
    const promptTemplate = readFileSync(join(panel.dir, check.prompt), "utf8");

    const calibration: CheckCalibration = {
      checkId: check.id,
      n: gold.entries.length,
      tp: 0,
      fp: 0,
      fn: 0,
      tn: 0,
      precision: null,
      recall: null,
      entries: [],
    };

    for (const entry of gold.entries) {
      const encounter = panel.encounters.find((e) => e.id === entry.encounterId);
      if (!encounter) continue; // validate reports this
      const encDir = join(panel.dir, "encounters", encounter.id);
      const transcript = readFileSync(join(encDir, encounter.inputs.transcript), "utf8").trim();
      const fhir = encounter.inputs.fhir
        ? readFileSync(join(encDir, encounter.inputs.fhir), "utf8").trim()
        : "";
      const reference = encounter.inputs.reference
        ? readFileSync(join(encDir, encounter.inputs.reference), "utf8").trim()
        : "";
      const output = readFileSync(join(panel.dir, entry.output), "utf8").trim();

      const result = await runRubricCheck(opts.client, {
        checkId: check.id,
        promptTemplate,
        vars: {
          TRANSCRIPT: transcript,
          FACTS: stringify(encounter.facts).trim(),
          OUTPUT: output,
          REFERENCE: reference,
          CHART: fhir,
        },
        ...(check.scoreRange !== undefined ? { scoreRange: check.scoreRange } : {}),
        model: opts.model,
        ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      });

      const judgeVerdict = result.score >= check.defaultThreshold ? "pass" : "fail";
      const correct = judgeVerdict === entry.expectedVerdict;
      if (entry.expectedVerdict === "pass" && judgeVerdict === "pass") calibration.tp += 1;
      else if (entry.expectedVerdict === "fail" && judgeVerdict === "pass") calibration.fp += 1;
      else if (entry.expectedVerdict === "pass" && judgeVerdict === "fail") calibration.fn += 1;
      else calibration.tn += 1;
      calibration.entries.push({
        id: entry.id,
        encounterId: entry.encounterId,
        expectedVerdict: entry.expectedVerdict,
        judgeVerdict,
        judgeScore: result.score,
        correct,
        detail: result.detail,
      });
    }

    Object.assign(calibration, confusion(calibration));
    results.push(calibration);
  }
  return results;
}
