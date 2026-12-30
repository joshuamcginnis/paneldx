import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { parseBundle, type PatientMaterial } from "./bundle.ts";
import { deriveFacts } from "./facts.ts";
import { assignTraps, type ScenarioSpec } from "./scenarios.ts";
import { selectTop, type ScoredPatient } from "./select.ts";

export * from "./bundle.ts";
export * from "./facts.ts";
export * from "./select.ts";
export * from "./scenarios.ts";

/** load all patient bundles from a Synthea output dir (fhir/*.json) */
export function loadCohort(dir: string): PatientMaterial[] {
  const fhirDir = join(dir, "fhir");
  if (!existsSync(fhirDir)) {
    throw new Error(
      `no fhir/ directory at ${fhirDir} — point --in at a Synthea output dir (see \`paneldx cohort generate\`)`,
    );
  }
  const files = readdirSync(fhirDir)
    .filter(
      (f) => f.endsWith(".json") && !f.startsWith("practitioner") && !f.startsWith("hospital"),
    )
    .toSorted();
  return files.map((f) => ({
    ...parseBundle(JSON.parse(readFileSync(join(fhirDir, f), "utf8"))),
    sourceFile: f,
  }));
}

export type CohortSelection = {
  scored: ScoredPatient[];
  scenarios: ScenarioSpec[];
};

/** select → facts → trap assignment, in one pass */
export function selectScenarios(materials: PatientMaterial[], k: number): CohortSelection {
  const scored = selectTop(materials, k);
  return {
    scored,
    scenarios: scored.map((s) => assignTraps(s, deriveFacts(s.material))),
  };
}
