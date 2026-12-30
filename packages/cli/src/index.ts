#!/usr/bin/env node
/** paneldx CLI. Usage: node packages/cli/src/index.ts <command> [args] */
import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { formatDiagnostics, hasErrors, validatePanel, type ValidatedPanel } from "@paneldx/core";
import { Command } from "commander";

export class CliError extends Error {
  readonly code: number;

  constructor(message: string, code: number = 1) {
    super(message);
    this.code = code;
  }
}

function loadPanel(panelDir: string, taxonomyPath: string, json: boolean): ValidatedPanel {
  const { diagnostics, panel } = validatePanel(panelDir, { taxonomyPath });
  if (json) {
    console.log(JSON.stringify({ diagnostics, valid: !hasErrors(diagnostics) }, null, 2));
  } else if (diagnostics.length > 0) {
    console.error(formatDiagnostics(diagnostics));
  }
  if (!panel) throw new CliError(`invalid panel: ${panelDir}`);
  return panel;
}

function defaultTaxonomyPath(panelDir: string): string {
  return resolve(join(panelDir, "../../taxonomy.yaml"));
}

function printDryRunPlan(panel: ValidatedPanel): void {
  const { manifest } = panel;
  const judge =
    process.env.PANELDX_LLM_MODEL ?? manifest.defaults?.judgeModel ?? "(set PANELDX_LLM_MODEL)";
  const temp = manifest.defaults?.judgeTemperature ?? "(default)";
  console.log(`panel ${manifest.id} v${manifest.version} (task: ${manifest.task})`);
  console.log(`judge: ${judge} (temperature ${temp})`);
  console.log(`encounters: ${panel.encounters.length}`);
  let total = 0;
  let rubric = 0;
  for (const enc of panel.encounters) {
    const labels = Object.entries(enc.labels)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    console.log(`\n  ${enc.id} [${labels}]`);
    for (const applied of enc.checks) {
      const check = manifest.checks.find((c) => c.id === applied.id);
      if (!check) continue; // validate already reported this
      const threshold = applied.threshold ?? check.defaultThreshold;
      const override = applied.threshold !== undefined ? " (override)" : "";
      console.log(
        `    ${check.type.padEnd(13)} ${check.id.padEnd(24)} threshold ${threshold.toFixed(2)}${override}`,
      );
      total += 1;
      if (check.type === "llm-rubric") rubric += 1;
    }
  }
  console.log(`\nexecutions: ${total} (${total - rubric} deterministic, ${rubric} llm-rubric)`);
  console.log("dry run — no LLM calls made; live runs land with DX-9 (issue #9)");
}

export function buildProgram(): Command {
  const program = new Command();

  program.name("paneldx").description("paneldx — run the panel before you ship");

  program
    .command("validate")
    .description("validate panel(s) against the schema (structure + cross-references)")
    .argument("<panel-dirs...>", "panel directory/directories to validate")
    .option(
      "--taxonomy <path>",
      "path to taxonomy.yaml (default: ../../taxonomy.yaml from each panel)",
    )
    .option("--json", "print machine-readable diagnostics")
    .action((panelDirs: string[], opts: { taxonomy?: string; json?: boolean }) => {
      let failures = 0;
      for (const panelDir of panelDirs) {
        const dir = resolve(panelDir);
        const taxonomyPath = resolve(opts.taxonomy ?? defaultTaxonomyPath(dir));
        const { diagnostics, panel } = validatePanel(dir, { taxonomyPath });
        if (opts.json) {
          console.log(
            JSON.stringify(
              { panel: panelDir, diagnostics, valid: !hasErrors(diagnostics) },
              null,
              2,
            ),
          );
        } else {
          if (diagnostics.length > 0) console.error(formatDiagnostics(diagnostics));
          if (panel) console.log(`valid: ${panelDir}`);
        }
        if (!panel) failures += 1;
      }
      if (failures > 0) throw new CliError(`${failures} of ${panelDirs.length} panel(s) invalid`);
    });

  program
    .command("run")
    .description("execute a panel against a system under test")
    .argument("<panel-dir>", "path to the panel directory")
    .option(
      "--taxonomy <path>",
      "path to taxonomy.yaml (default: ../../taxonomy.yaml from the panel)",
    )
    .option("--dry-run", "print the execution plan without making LLM calls")
    .action((panelDir: string, opts: { taxonomy?: string; dryRun?: boolean }) => {
      if (!opts.dryRun)
        throw new CliError("live execution is not implemented yet (issue #9) — use --dry-run", 2);
      const dir = resolve(panelDir);
      const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);
      printDryRunPlan(panel);
    });

  for (const cmd of ["generate", "cases", "gate"] as const) {
    program
      .command(cmd)
      .description("not implemented yet — see https://github.com/joshuamcginnis/paneldx/issues")
      .action(() => {
        throw new CliError(`"${cmd}" is not implemented yet`, 2);
      });
  }

  return program;
}

const invokedAs = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedAs === fileURLToPath(import.meta.url)) {
  try {
    process.loadEnvFile(); // .env is optional; PANELDX_LLM_* env vars
  } catch {
    // no .env — fine
  }
  try {
    buildProgram().parse();
  } catch (e) {
    if (e instanceof CliError) {
      console.error(e.message);
      process.exit(e.code);
    }
    throw e;
  }
}
