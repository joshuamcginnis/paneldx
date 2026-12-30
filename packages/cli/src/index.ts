#!/usr/bin/env node
/** paneldx CLI. Usage: node packages/cli/src/index.ts <command> [args] */
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  formatDiagnostics,
  hasErrors,
  toJsonl,
  validatePanel,
  type ValidatedPanel,
} from "@paneldx/core";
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

function fmtRatio(v: number | null): string {
  return v === null ? "n/a" : v.toFixed(2);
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
  console.log("dry run — no LLM calls made");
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
    .option(
      "--sut <url>",
      "base URL of the SUT's OpenAI-compatible endpoint (e.g. http://127.0.0.1:8787)",
    )
    .option("--out <path>", "results.jsonl output path (default: .paneldx/results.jsonl)")
    .option("--timeout <ms>", "per-call timeout for SUT/judge calls in ms (default 60000)")
    .action(
      async (
        panelDir: string,
        opts: { taxonomy?: string; dryRun?: boolean; sut?: string; out?: string; timeout?: string },
      ) => {
        const dir = resolve(panelDir);
        const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);
        if (opts.dryRun) {
          printDryRunPlan(panel);
          return;
        }
        if (!opts.sut) throw new CliError("live runs require --sut <url> (or use --dry-run)", 2);

        const { createAiSdkClient, llmConfigFromEnv, runPanel } = await import("@paneldx/judge");
        const hasRubric = panel.manifest.checks.some((c) => c.type === "llm-rubric");
        let llm:
          | { client: ReturnType<typeof createAiSdkClient>; model: string; temperature?: number }
          | undefined;
        if (hasRubric) {
          let env;
          try {
            env = llmConfigFromEnv(panel.manifest.defaults?.judgeModel);
          } catch (e) {
            throw new CliError(e instanceof Error ? e.message : String(e));
          }
          llm = {
            client: createAiSdkClient({
              apiKey: env.apiKey,
              baseURL: env.baseURL,
              prices: env.prices,
            }),
            model: env.model,
            temperature: panel.manifest.defaults?.judgeTemperature ?? 0,
          };
        }

        const timeoutMs = opts.timeout ? Number(opts.timeout) : 60_000;
        if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
          throw new CliError(`invalid --timeout: "${opts.timeout}"`, 2);
        const signal = AbortSignal.timeout(timeoutMs);

        const outPath = resolve(opts.out ?? ".paneldx/results.jsonl");
        const { run, checks } = await runPanel(panel, {
          sutUrl: opts.sut,
          signal,
          ...(llm !== undefined ? { llm } : {}),
        });
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, toJsonl([run, ...checks]));

        for (const record of checks) {
          const mark = record.pass ? "✓" : "✗";
          console.log(
            `${mark} ${record.encounterId} ${record.checkId}  score ${record.score.toFixed(2)} / threshold ${record.threshold.toFixed(2)}  ${record.detail}`,
          );
        }
        const cost = run.totals.costUsd;
        console.log(
          `\n${run.totals.passed}/${run.totals.checks} checks passed across ${run.totals.encounters} encounter(s)` +
            (run.totals.errors > 0 ? ` — ${run.totals.errors} encounter(s) errored` : "") +
            (cost === null ? "" : ` — judge cost $${cost.toFixed(6)}`),
        );
        console.log(`results: ${outPath}`);
        if (run.totals.errors > 0)
          throw new CliError(`${run.totals.errors} encounter(s) errored — run incomplete`);
      },
    );

  program
    .command("calibrate")
    .description("run judge self-calibration against the panel's gold set (live LLM calls)")
    .argument("<panel-dir>", "path to the panel directory")
    .option(
      "--taxonomy <path>",
      "path to taxonomy.yaml (default: ../../taxonomy.yaml from the panel)",
    )
    .action(async (panelDir: string, opts: { taxonomy?: string }) => {
      const dir = resolve(panelDir);
      const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);

      const { createAiSdkClient, llmConfigFromEnv, runCalibration } =
        await import("@paneldx/judge");
      let env;
      try {
        env = llmConfigFromEnv(panel.manifest.defaults?.judgeModel);
      } catch (e) {
        throw new CliError(e instanceof Error ? e.message : String(e));
      }
      const client = createAiSdkClient({
        apiKey: env.apiKey,
        baseURL: env.baseURL,
        prices: env.prices,
      });

      const results = await runCalibration(panel, {
        client,
        model: env.model,
        temperature: panel.manifest.defaults?.judgeTemperature ?? 0,
        signal: AbortSignal.timeout(60_000),
      });
      if (results.length === 0) {
        console.log("no gold set found (panels/<id>/gold/*.yaml) — nothing to calibrate");
        return;
      }
      for (const cal of results) {
        console.log(
          `\n${cal.checkId} (n=${cal.n})  precision ${fmtRatio(cal.precision)}  recall ${fmtRatio(cal.recall)}` +
            (cal.costUsd === null ? "" : `  judge cost $${cal.costUsd.toFixed(6)}`),
        );
        for (const entry of cal.entries) {
          const mark = entry.correct ? "✓" : "✗";
          console.log(
            `  ${mark} ${entry.id}  expected ${entry.expectedVerdict} / judge ${entry.judgeVerdict} (score ${entry.judgeScore.toFixed(2)})`,
          );
          if (!entry.correct) console.log(`    rationale: ${entry.detail}`);
        }
        if (cal.n < 10) console.log("  note: n < 10 — indicative only, not statistical evidence");
      }
    });

  program
    .command("gate")
    .description("diff a candidate run against a baseline; exit 1 on regressions")
    .requiredOption("--baseline <path>", "baseline results.jsonl")
    .requiredOption("--candidate <path>", "candidate results.jsonl")
    .option("--max-drop <0..1>", "also fail on score drops larger than this within passing checks")
    .option(
      "--update-baseline <path>",
      "copy the candidate over this baseline path after a passing gate",
    )
    .action(
      async (opts: {
        baseline: string;
        candidate: string;
        maxDrop?: string;
        updateBaseline?: string;
      }) => {
        const { diffRuns, formatGateReport, PanelMismatchError } = await import("@paneldx/judge");
        const { parseJsonl } = await import("@paneldx/core");

        const readResults = (path: string) => {
          try {
            return parseJsonl(readFileSync(resolve(path), "utf8"));
          } catch (e) {
            throw new CliError(
              `cannot read results at ${path}: ${e instanceof Error ? e.message : String(e)}`,
              2,
            );
          }
        };
        const baseline = readResults(opts.baseline);
        const candidate = readResults(opts.candidate);

        let maxDrop: number | undefined;
        if (opts.maxDrop !== undefined) {
          maxDrop = Number(opts.maxDrop);
          if (!Number.isFinite(maxDrop) || maxDrop < 0 || maxDrop > 1)
            throw new CliError(`invalid --max-drop: "${opts.maxDrop}"`, 2);
        }

        let report;
        try {
          report = diffRuns(baseline, candidate, maxDrop !== undefined ? { maxDrop } : {});
        } catch (e) {
          if (e instanceof PanelMismatchError) throw new CliError(e.message, 2);
          throw e;
        }
        console.log(formatGateReport(report));

        if (!report.pass) throw new CliError("regressions detected");
        if (opts.updateBaseline) {
          // atomic promote: tmp file + rename (a crash mid-write must not truncate the baseline)
          const target = resolve(opts.updateBaseline);
          mkdirSync(dirname(target), { recursive: true });
          const tmp = `${target}.tmp-${process.pid}`;
          writeFileSync(tmp, readFileSync(resolve(opts.candidate)));
          renameSync(tmp, target);
          console.log(`baseline updated: ${opts.updateBaseline}`);
        }
      },
    );

  program
    .command("emit")
    .description("emit a panel into a runner-native format")
    .argument("<runner>", "target runner (promptfoo)")
    .argument("<panel-dir>", "path to the panel directory")
    .option(
      "--taxonomy <path>",
      "path to taxonomy.yaml (default: ../../taxonomy.yaml from the panel)",
    )
    .option("--out <path>", "output path (default: .paneldx/promptfooconfig.yaml)")
    .action((runner: string, panelDir: string, opts: { taxonomy?: string; out?: string }) => {
      if (runner !== "promptfoo")
        throw new CliError(`unknown runner "${runner}" (supported: promptfoo)`, 2);
      const dir = resolve(panelDir);
      const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);

      const outPath = resolve(opts.out ?? ".paneldx/promptfooconfig.yaml");
      // adapters are dumb translators; dynamic import keeps them out of the hot path
      return import("@paneldx/adapters").then(({ emitPromptfooConfig }) => {
        const { yaml, harnessOnly } = emitPromptfooConfig(panel);
        mkdirSync(dirname(outPath), { recursive: true });
        writeFileSync(outPath, yaml);
        console.log(`wrote ${outPath}`);
        if (harnessOnly.length > 0) {
          console.log(
            `note: ${harnessOnly.length} deterministic check(s) are harness-only (run them via paneldx):`,
          );
          for (const id of harnessOnly) console.log(`  - ${id}`);
        }
        console.log(`next: promptfoo eval -c ${outPath} --grader <your-grading-provider>`);
        console.log(
          "(llm-rubric asserts need a grading provider; SUT endpoint defaults to http://127.0.0.1:8787, override via SUT_URL)",
        );
      });
    });

  for (const cmd of ["generate", "cases"] as const) {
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
    await buildProgram().parseAsync();
  } catch (e) {
    if (e instanceof CliError) {
      console.error(e.message);
      process.exit(e.code);
    }
    throw e;
  }
}
