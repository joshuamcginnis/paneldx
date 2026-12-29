/** paneldx CLI. Usage: node packages/cli/src/index.ts <command> [args] */
import { parseArgs } from "node:util";
import { join, resolve } from "node:path";

import { formatDiagnostics, hasErrors, validatePanel, type ValidatedPanel } from "@paneldx/core";

const HELP = `paneldx — run the panel before you ship

Commands:
  validate <panel-dir> [--taxonomy <path>] [--json]   validate a panel against the schema
  run <panel-dir> [--taxonomy <path>] --dry-run       print the execution plan (no LLM calls)
  generate | cases | gate                             not implemented yet (see issues #17, #12)

Options:
  --help                                              show this help
`;

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      json: { type: "boolean" },
      "dry-run": { type: "boolean" },
      taxonomy: { type: "string" },
    },
  });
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

function cmdValidate(positionals: string[], taxonomy: string | undefined, json: boolean): void {
  const panelDir = positionals[0] ?? fail("usage: paneldx validate <panel-dir>");
  const taxonomyPath = taxonomy ?? join(resolve(panelDir), "../../taxonomy.yaml");
  loadPanel(resolve(panelDir), resolve(taxonomyPath), json);
  if (!json) console.log(`valid: ${panelDir}`);
}

function cmdRun(positionals: string[], taxonomy: string | undefined, dryRun: boolean): void {
  const panelDir = positionals[0] ?? fail("usage: paneldx run <panel-dir> --dry-run");
  if (!dryRun) fail("live execution is not implemented yet (issue #9) — use --dry-run", 2);
  const taxonomyPath = taxonomy ?? join(resolve(panelDir), "../../taxonomy.yaml");
  const panel = loadPanel(resolve(panelDir), resolve(taxonomyPath), false);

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

const { values, positionals } = parse(process.argv.slice(2));
const [command, ...rest] = positionals;

if (values.help || command === undefined) {
  console.log(HELP);
  process.exit(command === undefined && !values.help ? 1 : 0);
}

switch (command) {
  case "validate":
    cmdValidate(rest, values.taxonomy, values.json ?? false);
    break;
  case "run":
    cmdRun(rest, values.taxonomy, values["dry-run"] ?? false);
    break;
  case "generate":
  case "cases":
  case "gate":
    fail(
      `"${command}" is not implemented yet — see https://github.com/joshuamcginnis/paneldx/issues`,
      2,
    );
    break;
  default:
    console.error(`unknown command: ${command}\n`);
    console.error(HELP);
    process.exit(1);
}
