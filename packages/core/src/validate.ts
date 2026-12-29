import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import { err, warn, type Diagnostic } from "./diagnostics.ts";
import {
  EncounterSchema,
  PanelManifestSchema,
  TaxonomySchema,
  type DeterministicKind,
  type Encounter,
  type PanelManifest,
} from "./schema.ts";

export type ValidatedPanel = {
  dir: string;
  manifest: PanelManifest;
  encounters: Encounter[];
};

export type ValidateOptions = {
  /** path to the repo-wide taxonomy.yaml */
  taxonomyPath: string;
};

/** Facts each deterministic kind needs; applying the check without them is an error. */
const KIND_REQUIRES_FACTS: Record<DeterministicKind, (keyof Encounter["facts"])[]> = {
  "medication-not-in-chart": ["medicationsInChart"],
  "laterality-consistency": ["laterality"],
};

function structural(
  file: string,
  code: string,
  result: z.ZodSafeParseResult<unknown>,
): Diagnostic[] {
  if (result.success) return [];
  return result.error.issues.map((i) =>
    err({ file, code, message: `${i.path.join(".") || "(root)"}: ${i.message}` }),
  );
}

export function validatePanel(
  panelDir: string,
  opts: ValidateOptions,
): { diagnostics: Diagnostic[]; panel?: ValidatedPanel } {
  const diagnostics: Diagnostic[] = [];
  const manifestPath = join(panelDir, "panel.yaml");

  /* ---- taxonomy ---- */
  let taxonomyIds = new Set<string>();
  if (!existsSync(opts.taxonomyPath)) {
    diagnostics.push(
      err({ file: opts.taxonomyPath, code: "missing-file", message: "taxonomy.yaml not found" }),
    );
  } else {
    const parsed = TaxonomySchema.safeParse(parse(readFileSync(opts.taxonomyPath, "utf8")));
    diagnostics.push(...structural(opts.taxonomyPath, "invalid-structure", parsed));
    if (parsed.success) taxonomyIds = new Set(parsed.data.entries.map((e) => e.id));
  }

  /* ---- manifest ---- */
  let manifest: PanelManifest | undefined;
  if (!existsSync(manifestPath)) {
    diagnostics.push(
      err({ file: manifestPath, code: "missing-file", message: "panel.yaml not found" }),
    );
  } else {
    const parsed = PanelManifestSchema.safeParse(parse(readFileSync(manifestPath, "utf8")));
    diagnostics.push(...structural(manifestPath, "invalid-structure", parsed));
    if (parsed.success) {
      manifest = parsed.data;
      const seen = new Set<string>();
      for (const check of manifest.checks) {
        if (seen.has(check.id)) {
          diagnostics.push(
            err({
              file: manifestPath,
              code: "duplicate-check-id",
              message: `check "${check.id}" defined twice`,
            }),
          );
        }
        seen.add(check.id);
        if (taxonomyIds.size > 0 && !taxonomyIds.has(check.taxonomy)) {
          diagnostics.push(
            err({
              file: manifestPath,
              code: "unknown-taxonomy",
              message: `check "${check.id}" references unknown taxonomy entry "${check.taxonomy}"`,
            }),
          );
        }
        if (check.type === "llm-rubric" && !existsSync(join(panelDir, check.prompt))) {
          diagnostics.push(
            err({
              file: manifestPath,
              code: "missing-prompt-file",
              message: `check "${check.id}" prompt not found: ${check.prompt}`,
            }),
          );
        }
      }
    }
  }

  /* ---- encounters ---- */
  const encounters: Encounter[] = [];
  const encountersDir = join(panelDir, "encounters");
  const checkById = new Map((manifest?.checks ?? []).map((c) => [c.id, c]));
  if (!existsSync(encountersDir)) {
    diagnostics.push(
      warn({ file: panelDir, code: "no-encounters", message: "no encounters/ directory" }),
    );
  } else {
    const seenIds = new Set<string>();
    for (const entry of readdirSync(encountersDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const encDir = join(encountersDir, entry.name);
      const encPath = join(encDir, "encounter.yaml");
      if (!existsSync(encPath)) {
        diagnostics.push(
          warn({ file: encDir, code: "missing-file", message: "directory without encounter.yaml" }),
        );
        continue;
      }
      const parsed = EncounterSchema.safeParse(parse(readFileSync(encPath, "utf8")));
      diagnostics.push(...structural(encPath, "invalid-structure", parsed));
      if (!parsed.success) continue;
      const enc = parsed.data;
      if (seenIds.has(enc.id)) {
        diagnostics.push(
          err({
            file: encPath,
            code: "duplicate-encounter-id",
            message: `encounter "${enc.id}" defined twice`,
          }),
        );
      }
      seenIds.add(enc.id);
      for (const [key, rel] of Object.entries(enc.inputs)) {
        if (rel && !existsSync(join(encDir, rel))) {
          diagnostics.push(
            err({
              file: encPath,
              code: "missing-input-file",
              message: `inputs.${key} not found: ${rel}`,
            }),
          );
        }
      }
      for (const applied of enc.checks) {
        const check = checkById.get(applied.id);
        if (!check) {
          diagnostics.push(
            err({
              file: encPath,
              code: "unknown-check",
              message: `encounter applies unknown check "${applied.id}"`,
            }),
          );
          continue;
        }
        if (check.type === "deterministic") {
          for (const factKey of KIND_REQUIRES_FACTS[check.kind]) {
            if (enc.facts[factKey] === undefined) {
              diagnostics.push(
                err({
                  file: encPath,
                  code: "missing-facts",
                  message: `check "${check.id}" (${check.kind}) requires facts.${factKey}`,
                }),
              );
            }
          }
        }
      }
      encounters.push(enc);
    }
  }

  if (diagnostics.some((d) => d.severity === "error") || !manifest) return { diagnostics };
  return { diagnostics, panel: { dir: panelDir, manifest, encounters } };
}
