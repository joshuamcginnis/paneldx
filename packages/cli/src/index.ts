/** paneldx CLI. Usage: node packages/cli/src/index.ts <command> [args] */
import { join, resolve } from "node:path";

import { formatDiagnostics, hasErrors, validatePanel, type ValidatedPanel } from "@paneldx/core";
import { Command } from "commander";

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

function loadPanel(panelDir: string, taxonomyPath: string, json: boolean): ValidatedPanel {
  const { diagnostics, panel } = validatePanel(panelDir, { taxonomyPath });
  if (json) {
    console.log(JSON.stringify({ diagnostics, valid: !hasErrors(diagnostics) }, null, 2));
  } else if (diagnostics.length > 0) {
    console.error(formatDiagnostics(diagnostics));
  }
  if (!panel) fail(`invalid panel: ${panelDir}`);
  return panel;
}

function defaultTaxonomyPath(panelDir: string): string {
  return resolve(join(panelDir, "../../taxonomy.yaml"));
}

function printDryRunPlan(panel: ValidatedPanel): void {
  const { manifest } = panel;
  const judge = manifest.defaults?.judgeModel ?? "(none set)";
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
        `    ${check.type.padEnd(13)} ${check.id.padEnd(24)} threshold ${threshold}${override}`,
      );
      total += 1;
      if (check.type === "llm-rubric") rubric += 1;
    }
  }
  console.log(`\nexecutions: ${total} (${total - rubric} deterministic, ${rubric} llm-rubric)`);
  console.log("dry run — no LLM calls made; live runs land with DX-9 (issue #9)");
}

const program = new Command();

program.name("paneldx").description("paneldx — run the panel before you ship");

program
  .command("validate")
  .description("validate a panel against the schema (structure + cross-references)")
  .argument("<panel-dir>", "path to the panel directory")
  .option(
    "--taxonomy <path>",
    "path to taxonomy.yaml (default: ../../taxonomy.yaml from the panel)",
  )
  .option("--json", "print machine-readable diagnostics")
  .action((panelDir: string, opts: { taxonomy?: string; json?: boolean }) => {
    const dir = resolve(panelDir);
    loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), opts.json ?? false);
    if (!opts.json) console.log(`valid: ${panelDir}`);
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
    if (!opts.dryRun) fail("live execution is not implemented yet (issue #9) — use --dry-run", 2);
    const dir = resolve(panelDir);
    const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);
    printDryRunPlan(panel);
  });

for (const cmd of ["generate", "cases", "gate"] as const) {
  program
    .command(cmd)
    .description("not implemented yet — see https://github.com/joshuamcginnis/paneldx/issues")
    .action(() => fail(`"${cmd}" is not implemented yet`, 2));
}

program.parse();
