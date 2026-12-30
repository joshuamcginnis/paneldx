import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";

import { parse, YAMLParseError } from "yaml";
import { z } from "zod";

import { err, warn, type Diagnostic } from "./diagnostics.ts";
import {
  EncounterSchema,
  GoldSetSchema,
  PanelManifestSchema,
  SUPPORTED_SCHEMA_VERSIONS,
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
export const KIND_REQUIRES_FACTS: Record<DeterministicKind, (keyof Encounter["facts"])[]> = {
  "medication-not-in-chart": ["medicationsInChart"],
  "laterality-consistency": ["laterality"],
};

function readYaml(file: string, diagnostics: Diagnostic[]): unknown {
  try {
    return parse(readFileSync(file, "utf8"));
  } catch (e) {
    const line =
      e instanceof YAMLParseError && e.linePos?.[0] ? ` at line ${e.linePos[0].line}` : "";
    const message = e instanceof Error ? e.message.split("\n")[0] : String(e);
    diagnostics.push(
      err({ file, code: "invalid-yaml", message: `YAML parse error${line}: ${message}` }),
    );
    return undefined;
  }
}

function structural(file: string, result: z.ZodSafeParseResult<unknown>): Diagnostic[] {
  if (result.success) return [];
  return result.error.issues.map((i) =>
    err({
      file,
      code: "invalid-structure",
      message: `${i.path.join(".") || "(root)"}: ${i.message}`,
    }),
  );
}

/** Panels are self-contained: refs must not escape their base dir. */
function escapes(baseDir: string, rel: string): boolean {
  const base = resolve(baseDir);
  const resolved = resolve(base, rel);
  return resolved !== base && !resolved.startsWith(base + sep);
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
    const raw = readYaml(opts.taxonomyPath, diagnostics);
    const parsed = TaxonomySchema.safeParse(raw);
    diagnostics.push(...structural(opts.taxonomyPath, parsed));
    if (parsed.success) {
      const seen = new Set<string>();
      for (const entry of parsed.data.entries) {
        if (seen.has(entry.id)) {
          diagnostics.push(
            err({
              file: opts.taxonomyPath,
              code: "duplicate-taxonomy-id",
              message: `taxonomy entry "${entry.id}" defined twice`,
            }),
          );
        }
        seen.add(entry.id);
      }
      taxonomyIds = seen;
    }
  }

  /* ---- manifest ---- */
  let manifest: PanelManifest | undefined;
  if (!existsSync(manifestPath)) {
    diagnostics.push(
      err({ file: manifestPath, code: "missing-file", message: "panel.yaml not found" }),
    );
  } else {
    const raw = readYaml(manifestPath, diagnostics);
    const parsed = PanelManifestSchema.safeParse(raw);
    diagnostics.push(...structural(manifestPath, parsed));
    if (parsed.success) {
      manifest = parsed.data;
      if (
        !SUPPORTED_SCHEMA_VERSIONS.includes(
          manifest.schemaVersion as (typeof SUPPORTED_SCHEMA_VERSIONS)[number],
        )
      ) {
        diagnostics.push(
          err({
            file: manifestPath,
            code: "unsupported-schema-version",
            message: `schemaVersion "${manifest.schemaVersion}" is not supported (supported: ${SUPPORTED_SCHEMA_VERSIONS.join(", ")})`,
          }),
        );
      }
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
        if (check.type === "llm-rubric") {
          if (escapes(panelDir, check.prompt)) {
            diagnostics.push(
              err({
                file: manifestPath,
                code: "path-escapes-panel",
                message: `check "${check.id}" prompt escapes the panel: ${check.prompt}`,
              }),
            );
          } else if (!existsSync(join(panelDir, check.prompt))) {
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
    const dirents = readdirSync(encountersDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .toSorted((a, b) => a.name.localeCompare(b.name));
    if (dirents.length === 0) {
      diagnostics.push(
        warn({
          file: encountersDir,
          code: "no-encounters",
          message: "encounters/ is empty — this panel gates nothing",
        }),
      );
    }
    const seenIds = new Set<string>();
    for (const entry of dirents) {
      const encDir = join(encountersDir, entry.name);
      const encPath = join(encDir, "encounter.yaml");
      if (!existsSync(encPath)) {
        diagnostics.push(
          warn({ file: encDir, code: "missing-file", message: "directory without encounter.yaml" }),
        );
        continue;
      }
      const raw = readYaml(encPath, diagnostics);
      const parsed = EncounterSchema.safeParse(raw);
      diagnostics.push(...structural(encPath, parsed));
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
      if (enc.id !== entry.name) {
        diagnostics.push(
          warn({
            file: encPath,
            code: "id-dir-mismatch",
            message: `encounter id "${enc.id}" does not match its directory "${entry.name}"`,
          }),
        );
      }
      for (const [key, rel] of Object.entries(enc.inputs)) {
        if (!rel) continue;
        if (escapes(encDir, rel)) {
          diagnostics.push(
            err({
              file: encPath,
              code: "path-escapes-panel",
              message: `inputs.${key} escapes the encounter dir: ${rel}`,
            }),
          );
        } else if (!existsSync(join(encDir, rel))) {
          diagnostics.push(
            err({
              file: encPath,
              code: "missing-input-file",
              message: `inputs.${key} not found: ${rel}`,
            }),
          );
        }
      }
      const appliedIds = new Set<string>();
      for (const applied of enc.checks) {
        if (appliedIds.has(applied.id)) {
          diagnostics.push(
            err({
              file: encPath,
              code: "duplicate-check-application",
              message: `encounter applies check "${applied.id}" more than once`,
            }),
          );
        }
        appliedIds.add(applied.id);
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

  /* ---- gold set (optional) ---- */
  const goldDir = join(panelDir, "gold");
  if (existsSync(goldDir)) {
    const encounterIds = new Set(encounters.map((e) => e.id));
    const seenGoldChecks = new Set<string>();
    for (const file of readdirSync(goldDir).toSorted()) {
      if (!file.endsWith(".yaml")) continue; // skips the samples/ dir and non-yaml files
      const goldPath = join(goldDir, file);
      const raw = readYaml(goldPath, diagnostics);
      const parsed = GoldSetSchema.safeParse(raw);
      diagnostics.push(...structural(goldPath, parsed));
      if (!parsed.success) continue;
      const gold = parsed.data;
      if (seenGoldChecks.has(gold.checkId)) {
        diagnostics.push(
          err({
            file: goldPath,
            code: "duplicate-gold-check",
            message: `second gold set for check "${gold.checkId}" — one file per check`,
          }),
        );
      }
      seenGoldChecks.add(gold.checkId);
      if (file !== `${gold.checkId}.yaml`) {
        diagnostics.push(
          warn({
            file: goldPath,
            code: "gold-filename-mismatch",
            message: `convention: gold file should be named "${gold.checkId}.yaml"`,
          }),
        );
      }
      const seenEntryIds = new Set<string>();
      const check = checkById.get(gold.checkId);
      if (!check) {
        diagnostics.push(
          err({
            file: goldPath,
            code: "unknown-check",
            message: `gold set references unknown check "${gold.checkId}"`,
          }),
        );
      } else if (check.type !== "llm-rubric") {
        diagnostics.push(
          err({
            file: goldPath,
            code: "gold-on-deterministic",
            message: `gold set targets deterministic check "${gold.checkId}" (calibration applies to llm-rubric checks)`,
          }),
        );
      }
      for (const entry of gold.entries) {
        if (seenEntryIds.has(entry.id)) {
          diagnostics.push(
            err({
              file: goldPath,
              code: "duplicate-gold-entry",
              message: `gold entry "${entry.id}" defined twice`,
            }),
          );
        }
        seenEntryIds.add(entry.id);
        if (!encounterIds.has(entry.encounterId)) {
          diagnostics.push(
            err({
              file: goldPath,
              code: "unknown-encounter",
              message: `gold entry "${entry.id}" references unknown encounter "${entry.encounterId}"`,
            }),
          );
        }
        if (escapes(panelDir, entry.output)) {
          diagnostics.push(
            err({
              file: goldPath,
              code: "path-escapes-panel",
              message: `gold entry "${entry.id}" output escapes the panel: ${entry.output}`,
            }),
          );
        } else if (!existsSync(join(panelDir, entry.output))) {
          diagnostics.push(
            err({
              file: goldPath,
              code: "missing-input-file",
              message: `gold entry "${entry.id}" output not found: ${entry.output}`,
            }),
          );
        }
      }
    }
  }

  if (diagnostics.some((d) => d.severity === "error") || !manifest) return { diagnostics };
  return { diagnostics, panel: { dir: panelDir, manifest, encounters } };
}
