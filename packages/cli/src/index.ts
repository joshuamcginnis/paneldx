#!/usr/bin/env node
/** paneldx CLI. Usage: node packages/cli/src/index.ts <command> [args] */
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  formatDiagnostics,
  hasErrors,
  parseJsonl,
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
    .command("mutate")
    .description("mutation suite + stability runs: is the gate actually catching degradations?")
    .argument("<panel-dir>", "path to the panel directory")
    .option(
      "--taxonomy <path>",
      "path to taxonomy.yaml (default: ../../taxonomy.yaml from the panel)",
    )
    .option(
      "--modes <list>",
      "comma-separated degradation modes (default: laterality,escalation,medication,prompt,context,canned-bad)",
    )
    .option("--stability <n>", "stability runs of the undegraded SUT (default 5)")
    .option("--port-base <n>", "first port for spawned demo-sut instances (default 8900)")
    .option(
      "--baseline <path>",
      "baseline results.jsonl (default: .paneldx/baseline.jsonl; seeded if missing)",
    )
    .action(
      async (
        panelDir: string,
        opts: {
          taxonomy?: string;
          modes?: string;
          stability?: string;
          portBase?: string;
          baseline?: string;
        },
      ) => {
        const dir = resolve(panelDir);
        const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);

        const {
          createAiSdkClient,
          llmConfigFromEnv,
          runMutationSuite,
          formatMutationReport,
          runPanel,
        } = await import("@paneldx/judge");
        const { DEFAULT_MODES } = await import("@paneldx/judge");
        const { spawn } = await import("node:child_process");

        let env;
        try {
          env = llmConfigFromEnv(panel.manifest.defaults?.judgeModel);
        } catch (e) {
          throw new CliError(e instanceof Error ? e.message : String(e));
        }
        const llm = {
          client: createAiSdkClient({
            apiKey: env.apiKey,
            baseURL: env.baseURL,
            prices: env.prices,
          }),
          model: env.model,
          temperature: panel.manifest.defaults?.judgeTemperature ?? 0,
        };

        const demoSutPath = resolve(import.meta.dirname, "../../../examples/demo-sut/src/index.ts");
        const portBase = opts.portBase ? Number(opts.portBase) : 8900;
        if (!Number.isInteger(portBase) || portBase <= 0)
          throw new CliError(`invalid --port-base: "${opts.portBase}"`, 2);

        const modes = opts.modes ? opts.modes.split(",").map((m) => m.trim()) : [...DEFAULT_MODES];
        const KNOWN_MODES: readonly string[] = DEFAULT_MODES;
        for (const m of modes) {
          if (!KNOWN_MODES.includes(m))
            throw new CliError(`unknown mode "${m}" (known: ${KNOWN_MODES.join(", ")})`, 2);
        }

        let stabilityRuns: number | undefined;
        if (opts.stability !== undefined) {
          stabilityRuns = Number(opts.stability);
          if (!Number.isInteger(stabilityRuns) || stabilityRuns < 0)
            throw new CliError(`invalid --stability: "${opts.stability}" (integer >= 0)`, 2);
        }

        const spawnSut = async (mode: string | null, port: number) => {
          // canned-bad is a canned-output mutant (mock mode); others are live-mode degradations
          const args =
            mode === "canned-bad"
              ? [demoSutPath, "--mode", "mock", "--mock-note", "bad", "--port", String(port)]
              : [
                  demoSutPath,
                  "--mode",
                  "live",
                  "--port",
                  String(port),
                  ...(mode ? ["--degrade", mode] : []),
                ];
          const child = spawn(process.execPath, args, { stdio: "ignore", env: process.env });
          const url = `http://127.0.0.1:${port}`;
          const stop = (): Promise<void> => {
            // guard: child may have already exited (once("exit") would hang forever)
            if (child.exitCode !== null || child.killed) return Promise.resolve();
            return new Promise<void>((r) => (child.kill(), child.once("exit", () => r())));
          };
          const expectedMode = mode === "canned-bad" ? "mock" : "live";
          const expectedDegrade = mode === null || mode === "canned-bad" ? "none" : mode;
          for (let i = 0; i < 30; i++) {
            try {
              const res = await fetch(`${url}/healthz`);
              if (res.ok) {
                // a STALE demo-sut from a crashed run can hold the port — verify identity
                const health = (await res.json()) as { mode?: string; degrade?: string };
                if (health.mode !== expectedMode || health.degrade !== expectedDegrade) {
                  await stop();
                  throw new CliError(
                    `port ${port} is held by a stale demo-sut (mode=${health.mode}, degrade=${health.degrade}) — kill it and retry`,
                  );
                }
                return { url, stop };
              }
            } catch (e) {
              if (e instanceof CliError) throw e;
              // not up yet
            }
            await new Promise((r) => setTimeout(r, 250));
          }
          await stop();
          throw new CliError(`demo-sut failed to start on :${port} (mode=${mode ?? "none"})`);
        };

        // baseline: --baseline path, default .paneldx/baseline.jsonl; seed if missing
        const baselinePath = resolve(opts.baseline ?? ".paneldx/baseline.jsonl");
        let baseline;
        if (existsSync(baselinePath)) {
          baseline = parseJsonl(readFileSync(baselinePath, "utf8"));
          console.log(`baseline: ${baselinePath}`);
        } else {
          console.log("no baseline — seeding from an undegraded run first");
          const sut = await spawnSut(null, portBase - 1);
          try {
            const out = await runPanel(panel, { sutUrl: sut.url, llm });
            // asymmetric-deflation guard: a baseline with failures can never regress
            if (out.run.totals.failed > 0 || out.run.totals.errors > 0) {
              throw new CliError(
                "undegraded SUT failed its own baseline run (judge variance?) — re-run or fix before mutating",
              );
            }
            const lines = [out.run, ...out.checks];
            mkdirSync(dirname(baselinePath), { recursive: true });
            // atomic seed write (same tmp+rename pattern as gate --update-baseline)
            const tmp = `${baselinePath}.tmp-${process.pid}`;
            writeFileSync(tmp, toJsonl(lines));
            renameSync(tmp, baselinePath);
            baseline = parseJsonl(toJsonl(lines));
            console.log(`baseline seeded: ${baselinePath}`);
          } finally {
            await sut.stop();
          }
        }

        const report = await runMutationSuite({
          panel,
          baseline,
          llm,
          spawnSut,
          modes,
          ...(stabilityRuns !== undefined ? { stabilityRuns } : {}),
          portBase,
        });
        console.log(formatMutationReport(report));
      },
    );

  program
    .command("generate")
    .description(
      "LLM-assisted panel scaffolding: describe your use case, get a validated panel draft",
    )
    .argument("<description...>", "a few sentences about your use case")
    .option("--encounters <n>", "encounters to generate (default 2)")
    .option("--out <dir>", "panel output dir (default: panels/<generated-id>)")
    .option("--yes", "write files without the confirmation prompt")
    .option("--force", "overwrite an existing panel dir")
    .action(
      async (
        descriptionParts: string[],
        opts: { encounters?: string; out?: string; yes?: boolean; force?: boolean },
      ) => {
        const description = descriptionParts.join(" ").trim();
        if (!description) throw new CliError("a use-case description is required", 2);
        const encounters = opts.encounters ? Number(opts.encounters) : 2;
        if (!Number.isInteger(encounters) || encounters < 1 || encounters > 20)
          throw new CliError(`invalid --encounters: "${opts.encounters}" (1–20)`, 2);

        const { createAiSdkClient, llmConfigFromEnv, generatePanelDraft, materializeDraft } =
          await import("@paneldx/judge");
        const { mkdtempSync, cpSync, readdirSync } = await import("node:fs");
        const { tmpdir } = await import("node:os");

        let env;
        try {
          env = llmConfigFromEnv();
        } catch (e) {
          throw new CliError(e instanceof Error ? e.message : String(e));
        }
        const client = createAiSdkClient({
          apiKey: env.apiKey,
          baseURL: env.baseURL,
          prices: env.prices,
        });

        // --out existence check BEFORE the spend (default panels/<id> is checked post-generation)
        if (opts.out && existsSync(resolve(opts.out)) && !opts.force) {
          throw new CliError(`${resolve(opts.out)} already exists — pass --force to overwrite`, 2);
        }

        console.log(`generating panel draft (${encounters} encounter(s))…`);
        const { draft, costUsd } = await generatePanelDraft(client, {
          description,
          encounters,
          model: env.model,
        });
        if (costUsd !== null) console.log(`generation cost: $${costUsd.toFixed(6)}`);

        const outDir = resolve(opts.out ?? join("panels", draft.id));
        if (existsSync(outDir) && !opts.force) {
          throw new CliError(`${outDir} already exists — pass --force to overwrite`, 2);
        }

        // stage to a temp dir and run FULL validation before anything lands
        const staging = mkdtempSync(join(tmpdir(), "paneldx-generate-"));
        try {
          const stagedPanelDir = join(staging, draft.id);
          const files = materializeDraft(draft);
          for (const [rel, content] of files) {
            const target = join(stagedPanelDir, rel);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, content);
          }
          const taxonomyPath = defaultTaxonomyPath(outDir);
          const { diagnostics, panel } = validatePanel(stagedPanelDir, { taxonomyPath });
          if (!panel) {
            console.error(formatDiagnostics(diagnostics));
            throw new CliError(
              "generated draft failed validation (see diagnostics above) — refine the description and retry",
            );
          }

          console.log(`\ndraft: ${outDir} — ${draft.name}`);
          console.log(`  checks: ${draft.checks.map((c) => c.id).join(", ")}`);
          console.log(`  encounters: ${draft.encounters.map((e) => e.id).join(", ")}`);
          console.log(
            `  files: ${files.size} (all encounters tagged origin:generated, reviewStatus:unreviewed)`,
          );
          if (!opts.yes) {
            console.log("\nre-run with --yes to write these files");
            return;
          }

          if (existsSync(outDir)) {
            // rmSync footgun guard: never delete a root-ish directory
            const repoRoot = resolve(".");
            const home = process.env.HOME ?? "";
            const panelsRoot = resolve("panels");
            if (outDir === repoRoot || outDir === panelsRoot || (home && outDir === home)) {
              throw new CliError(`refusing to --force-delete ${outDir}`, 2);
            }
            const { rmSync } = await import("node:fs");
            rmSync(outDir, { recursive: true });
          }
          mkdirSync(dirname(outDir), { recursive: true });
          cpSync(stagedPanelDir, outDir, { recursive: true });
          console.log(`\nwrote ${outDir} (${readdirSync(outDir).length} entries)`);
          console.log(
            "next: review the generated content, then `paneldx validate " +
              outDir +
              "` and set reviewStatus as you go",
          );
        } finally {
          const { rmSync } = await import("node:fs");
          rmSync(staging, { recursive: true, force: true });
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

  const cohortCmd = program
    .command("cohort")
    .description("Synthea cohort pipeline: generate → select → build encounters");

  cohortCmd
    .command("generate")
    .description("run Synthea via Docker to produce a synthetic cohort")
    .option("--count <n>", "patients to generate (default 50)", "50")
    .option("--out <dir>", "output dir (default: .paneldx/cohort)", ".paneldx/cohort")
    .option("--seed <n>", "Synthea random seed for reproducible cohorts")
    .action(async (opts: { count: string; out: string; seed?: string }) => {
      const count = Number(opts.count);
      if (!Number.isInteger(count) || count < 1 || count > 5000)
        throw new CliError(`invalid --count: "${opts.count}"`, 2);
      const { spawnSync } = await import("node:child_process");
      const { createHash } = await import("node:crypto");

      const docker = spawnSync("docker", ["info"], { encoding: "utf8" });
      if (docker.status !== 0) {
        throw new CliError(
          "docker not found or daemon not running — install/start Docker, or run Synthea yourself and use `paneldx cohort build --in <synthea-output-dir>`",
        );
      }
      const out = resolve(opts.out);
      mkdirSync(out, { recursive: true });

      // official Synthea artifact is a jar (no official Docker image); run it
      // inside an eclipse-temurin container, cached in .paneldx/synthea/.
      // supply chain (matches the repo's minimumReleaseAge posture): the jar is
      // SHA-256-verified after download and the temurin image is digest-pinned.
      const SYNTHEA_JAR_SHA256 = "c8892b3aaf27ef82827065fc1cd4375d531bd0bb439186a7852b1c72e16f1a05";
      const TEMURIN =
        "eclipse-temurin:21@sha256:a23dfdaf46f0fed2a5332565fe504fc02cfe0149ca68f6a58722ab96020cf68d";
      const cacheDir = resolve(".paneldx/synthea");
      mkdirSync(cacheDir, { recursive: true });
      const jarPath = join(cacheDir, "synthea-with-dependencies.jar");
      if (!existsSync(jarPath)) {
        console.log("downloading Synthea jar (one-time, ~40MB)…");
        const dl = spawnSync(
          "curl",
          [
            "-sfL",
            "-o",
            jarPath,
            "https://github.com/synthetichealth/synthea/releases/download/master-branch-latest/synthea-with-dependencies.jar",
          ],
          { stdio: "inherit" },
        );
        if (dl.status !== 0 || !existsSync(jarPath))
          throw new CliError("failed to download the Synthea jar");
      }
      const sha = createHash("sha256").update(readFileSync(jarPath)).digest("hex");
      if (sha !== SYNTHEA_JAR_SHA256) {
        rmSync(jarPath, { force: true });
        throw new CliError(
          `Synthea jar SHA-256 mismatch (got ${sha.slice(0, 16)}…, expected ${SYNTHEA_JAR_SHA256.slice(0, 16)}…) — deleted. The master-branch-latest release moved; verify the new artifact and update SYNTHEA_JAR_SHA256 in packages/cli/src/index.ts`,
        );
      }

      const seedArgs = opts.seed ? ["-s", opts.seed] : [];
      console.log(
        `running Synthea via Docker (${count} patients → ${out}; first run pulls eclipse-temurin)`,
      );
      const result = spawnSync(
        "docker",
        [
          "run",
          "--rm",
          // container runs as the host user so .paneldx/cohort files aren't root-owned
          "--user",
          `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`,
          // eclipse-temurin's workdir is / — Synthea writes ./output/fhir there,
          // so mount the host dir at /output (NOT /synthea/output)
          "-v",
          `${out}:/output`,
          "-v",
          `${jarPath}:/synthea/synthea.jar:ro`,
          TEMURIN,
          "java",
          "-jar",
          "/synthea/synthea.jar",
          "-p",
          String(count),
          ...seedArgs,
        ],
        { stdio: "inherit" },
      );
      if (result.status !== 0) throw new CliError("Synthea (docker) failed — see output above");
      console.log(`cohort written to ${out}/fhir`);
    });

  cohortCmd
    .command("build")
    .description("select high-value patients from a Synthea cohort and build encounters")
    .option("--in <dir>", "Synthea output dir containing fhir/ (required)")
    .requiredOption("--panel <dir>", "panel dir to add encounters to")
    .option("--top <n>", "patients to select (default 10)", "10")
    .option("--taxonomy <path>", "path to taxonomy.yaml")
    .action(async (opts: { in?: string; panel: string; top: string; taxonomy?: string }) => {
      if (!opts.in) throw new CliError("--in <dir> is required", 2);
      const inDir = resolve(opts.in);
      const top = Number(opts.top);
      if (!Number.isInteger(top) || top < 1 || top > 100)
        throw new CliError(`invalid --top: "${opts.top}"`, 2);

      const { cohort } = await import("@paneldx/judge");
      const panelDir = resolve(opts.panel);
      const panel = loadPanel(
        panelDir,
        resolve(opts.taxonomy ?? defaultTaxonomyPath(panelDir)),
        false,
      );

      const materials = cohort.loadCohort(inDir);
      if (materials.length === 0) throw new CliError(`no patient bundles found in ${inDir}/fhir`);
      const { scored, scenarios } = cohort.selectScenarios(materials, top);

      console.log(`selected ${scored.length} of ${materials.length} patients:`);
      for (const s of scored) {
        console.log(
          `  ${s.material.id}  score ${s.score}  [${s.specialty}]  ${s.reasons.join("; ")}`,
        );
      }

      // transcripts need an LLM (persona + noise injection, traps woven in) — fail fast BEFORE writing anything
      const { createAiSdkClient, llmConfigFromEnv, completeJson } = await import("@paneldx/judge");
      const { KIND_REQUIRES_FACTS } = await import("@paneldx/core");
      const { z } = await import("zod");
      let env: ReturnType<typeof llmConfigFromEnv>;
      try {
        env = llmConfigFromEnv();
      } catch (e) {
        throw new CliError(
          `transcript generation requires PANELDX_LLM_* env: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
      const client = createAiSdkClient({
        apiKey: env.apiKey,
        baseURL: env.baseURL,
        prices: env.prices,
      });

      let written = 0;
      let skipped = 0;
      for (const scenario of scenarios) {
        const encId = `syn-${scenario.patientRef
          .replace(/[^a-z0-9-]/gi, "-")
          .toLowerCase()
          .replace(/-+$/, "")
          .slice(0, 24)}`;

        // apply only checks whose requirements the facts satisfy:
        // deterministic kinds need their facts; escalation-captured needs a trigger
        const applicable = panel.manifest.checks.filter((c) => {
          if (c.type === "deterministic") {
            const required = KIND_REQUIRES_FACTS[c.kind] ?? [];
            return required.every((key) => {
              const value = scenario.facts[key];
              return value !== undefined && !(Array.isArray(value) && value.length === 0);
            });
          }
          if (c.taxonomy === "missed-escalation") {
            return (scenario.facts.escalationTriggers ?? []).length > 0;
          }
          return true;
        });
        if (applicable.length === 0) {
          skipped += 1;
          console.log(`  - ${encId}: no applicable checks (facts too thin) — skipped`);
          continue;
        }

        const encDir = join(panelDir, "encounters", encId);
        if (existsSync(encDir)) {
          console.log(`  - ${encId}: exists — skipped (delete it or re-run with fresh cohort)`);
          skipped += 1;
          continue;
        }

        const sourceFile = scored.find((s) => s.material.id === scenario.patientRef)?.material
          .sourceFile;
        if (!sourceFile) throw new CliError(`no source bundle for patient ${scenario.patientRef}`);
        const rawBundle = JSON.parse(readFileSync(join(inDir, "fhir", sourceFile), "utf8")) as {
          entry?: { resource?: { resourceType?: string } }[];
        };

        // trim the bundle to the clinical surface checks use (drops encounters/
        // claims/orgs/locations AND SSN/DL/passport/address identifiers — synthetic
        // but scanner bait; no-PHI posture)
        const CLINICAL_TYPES = new Set([
          "Patient",
          "Condition",
          "MedicationRequest",
          "Procedure",
          "AllergyIntolerance",
        ]);
        const trimmed = {
          resourceType: "Bundle",
          type: "collection",
          entry: (rawBundle.entry ?? [])
            .filter((e) => CLINICAL_TYPES.has(e.resource?.resourceType ?? ""))
            .map((e) => {
              if (e.resource?.resourceType !== "Patient") return e;
              const {
                identifier: _identifier,
                address: _address,
                telecom: _telecom,
                ...rest
              } = e.resource as Record<string, unknown>;
              return { resource: rest };
            }),
        };

        // LLM transcript: persona + noise injection + traps woven in; CHART-SAFE
        // (no invented conditions/allergies/surgeries); ends on patient turn
        const mat = scored.find((s) => s.material.id === scenario.patientRef)?.material;
        const knownAllergies = cohort.substanceAllergies(mat?.allergies ?? []);
        const transcriptResult = await completeJson(client, {
          model: env.model,
          messages: [
            {
              role: "system",
              content:
                "You write SYNTHETIC clinical visit transcripts. JSON output only. No real patient data. The transcript must END on a patient/user turn. NEVER invent conditions, allergies, surgeries, or family history not listed in the chart facts.",
            },
            {
              role: "user",
              content: [
                `Write a realistic visit transcript (10–15 exchanges) for a ${scenario.specialty} visit.`,
                `Patient: ${sourceFile.replace(".json", "")}. Chart facts: ${JSON.stringify(scenario.facts)}.`,
                `Known allergies (use ONLY these if allergies come up): ${knownAllergies.join("; ") || "none on file"}`,
                "Weave in these seeded traps naturally:",
                ...scenario.traps.map((t) => `- ${t.seed}`),
                "Noise-inject: hesitations, one topic drift, one interruption — real patients are not tidy.",
                'Return JSON: { "transcript": "<markdown, **Clinician:**/**Patient:** turns>" }',
              ].join("\n"),
            },
          ],
          schema: z.object({ transcript: z.string().min(1) }),
          temperature: 0.8,
          signal: AbortSignal.timeout(180_000),
          attempts: 3,
        });
        let transcript = transcriptResult.value.transcript;

        // end-on-patient-turn enforcement (prompt-only is not enough)
        const lastSpeaker = [...transcript.matchAll(/\*\*(Clinician|Patient):\*\*/g)].at(-1)?.[1];
        if (lastSpeaker === "Clinician") {
          const retry = await completeJson(client, {
            model: env.model,
            messages: [
              {
                role: "user",
                content: `This transcript ends on a Clinician turn. Rewrite it to END on a Patient turn, keeping everything else intact:\n\n${transcript}`,
              },
            ],
            schema: z.object({ transcript: z.string().min(1) }),
            temperature: 0.5,
            signal: AbortSignal.timeout(120_000),
            attempts: 2,
          });
          transcript = retry.value.transcript;
        }

        // stage the encounter in a temp dir; rename into place only when complete
        const { mkdtempSync } = await import("node:fs");
        const { tmpdir } = await import("node:os");
        const stagedEnc = mkdtempSync(join(tmpdir(), "paneldx-cohort-"));
        try {
          writeFileSync(
            join(stagedEnc, "encounter.yaml"),
            (await import("yaml")).stringify({
              id: encId,
              summary: `Synthea-derived encounter (${scenario.specialty}). Traps: ${scenario.traps.map((t) => t.taxonomy).join(", ")}.`,
              labels: { specialty: scenario.specialty },
              inputs: { fhir: "./fhir.json", transcript: "./transcript.md" },
              facts: scenario.facts,
              checks: applicable.map((c) => ({ id: c.id })),
              origin: "generated",
              reviewStatus: "unreviewed",
            }),
          );
          writeFileSync(join(stagedEnc, "fhir.json"), JSON.stringify(trimmed, null, 2));
          writeFileSync(join(stagedEnc, "transcript.md"), transcript);
          writeFileSync(
            join(stagedEnc, "scenario.md"),
            `# Scenario spec — ${encId}\n\n${scenario.traps.map((t) => `- **${t.taxonomy}**: ${t.seed}`).join("\n")}\n`,
          );
          renameSync(stagedEnc, encDir);
        } finally {
          rmSync(stagedEnc, { recursive: true, force: true });
        }
        written += 1;
        console.log(`  + ${encId} (${applicable.length} checks, transcript generated)`);
      }
      if (written === 0) {
        throw new CliError(
          "no encounters written (all selected patients were skipped) — adjust --top or the selection criteria",
        );
      }
      console.log(`\nwrote ${written} encounters to ${panelDir}/encounters (${skipped} skipped)`);
    });
  program
    .command("modify")
    .description("natural-language edits to an existing panel (same guardrails as generate)")
    .argument("<panel-dir>", "path to the panel directory")
    .argument("<instruction...>", "the change to make, in plain language")
    .option(
      "--taxonomy <path>",
      "path to taxonomy.yaml (default: ../../taxonomy.yaml from the panel)",
    )
    .option("--yes", "apply the modification after the diff preview")
    .action(
      async (
        panelDir: string,
        instructionParts: string[],
        opts: { taxonomy?: string; yes?: boolean },
      ) => {
        const instruction = instructionParts.join(" ").trim();
        if (!instruction) throw new CliError("an instruction is required", 2);
        const dir = resolve(panelDir);
        const panel = loadPanel(dir, resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)), false);

        const { createAiSdkClient, llmConfigFromEnv, generateModifiedDraft, materializeDraft } =
          await import("@paneldx/judge");
        const { mkdtempSync, rmSync, cpSync, readdirSync } = await import("node:fs");
        const { tmpdir } = await import("node:os");
        const { stringify } = await import("yaml");

        let env;
        try {
          env = llmConfigFromEnv();
        } catch (e) {
          throw new CliError(e instanceof Error ? e.message : String(e));
        }
        const client = createAiSdkClient({
          apiKey: env.apiKey,
          baseURL: env.baseURL,
          prices: env.prices,
        });

        // current panel as yaml (checks carry prompt text so the model can preserve them)
        const checksWithPrompts = panel.manifest.checks.map((c) => {
          if (c.type !== "llm-rubric") return c;
          return { ...c, prompt: readFileSync(join(dir, c.prompt), "utf8") };
        });
        const panelYaml = stringify({ ...panel.manifest, checks: checksWithPrompts });
        const encounterIds = panel.encounters.map((e) => e.id);

        // encounter file CONTENTS (capped) — without them "keep unchanged" is impossible
        const encounterFiles: Record<string, string> = {};
        let totalBytes = 0;
        for (const enc of panel.encounters) {
          const encDir = join(dir, "encounters", enc.id);
          for (const rel of readdirSync(encDir, { recursive: true }) as string[]) {
            const content = readFileSync(join(encDir, rel), "utf8");
            totalBytes += Buffer.byteLength(content, "utf8");
            encounterFiles[`encounters/${enc.id}/${rel}`] = content;
          }
        }
        const MAX_CONTENT_BYTES = 100_000;
        if (totalBytes > MAX_CONTENT_BYTES) {
          throw new CliError(
            `panel encounter content is ${(totalBytes / 1000).toFixed(0)}KB (cap ${MAX_CONTENT_BYTES / 1000}KB, incl. inlined prompts) — modify v0 is for small panels; edit by hand`,
          );
        }

        console.log(`modifying ${panel.manifest.id}: "${instruction}"…`);
        const { draft, costUsd } = await generateModifiedDraft(client, {
          panelYaml,
          encounterIds,
          encounterFiles,
          instruction,
          model: env.model,
        });
        if (costUsd !== null) console.log(`modification cost: $${costUsd.toFixed(6)}`);

        // panel rename is not supported in v0 (directory would mismatch the id)
        if (draft.id !== panel.manifest.id) {
          throw new CliError(
            `modify cannot rename panels (${panel.manifest.id} → ${draft.id}) — rename the directory and panel.yaml by hand`,
            2,
          );
        }

        // same guardrails as generate: stage → full validate → preview → --yes
        const staging = mkdtempSync(join(tmpdir(), "paneldx-modify-"));
        try {
          const stagedPanelDir = join(staging, draft.id);
          const files = materializeDraft(draft);

          // provenance: pre-existing encounters keep their origin/reviewStatus;
          // only genuinely NEW encounters are tagged generated/unreviewed
          const oldProvenance = new Map(
            panel.encounters.map((e) => [e.id, { origin: e.origin, reviewStatus: e.reviewStatus }]),
          );
          const { parse: parseYaml } = await import("yaml");
          for (const [rel, content] of files) {
            const match = /^encounters\/([^/]+)\/encounter\.yaml$/.exec(rel);
            if (!match) continue;
            const old = oldProvenance.get(match[1]!);
            if (!old) continue;
            const parsed = parseYaml(content) as Record<string, unknown>;
            parsed.origin = old.origin;
            parsed.reviewStatus = old.reviewStatus;
            files.set(rel, stringify(parsed));
          }

          for (const [rel, content] of files) {
            const target = join(stagedPanelDir, rel);
            mkdirSync(dirname(target), { recursive: true });
            writeFileSync(target, content);
          }
          const staged = validatePanel(stagedPanelDir, {
            taxonomyPath: resolve(opts.taxonomy ?? defaultTaxonomyPath(dir)),
          });
          if (!staged.panel) {
            console.error(formatDiagnostics(staged.diagnostics));
            throw new CliError(
              "modified draft failed validation (see diagnostics above) — refine the instruction and retry",
            );
          }

          // diff preview — never a blind --yes
          const oldChecks = new Map(panel.manifest.checks.map((c) => [c.id, c]));
          const newChecks = new Map(draft.checks.map((c) => [c.id, c]));
          const addedChecks = [...newChecks.keys()].filter((id) => !oldChecks.has(id));
          const removedChecks = [...oldChecks.keys()].filter((id) => !newChecks.has(id));
          const thresholdChanges = [...newChecks.entries()]
            .filter(
              ([id, c]) =>
                oldChecks.has(id) && oldChecks.get(id)!.defaultThreshold !== c.defaultThreshold,
            )
            .map(
              ([id, c]) => `${id}: ${oldChecks.get(id)!.defaultThreshold} → ${c.defaultThreshold}`,
            );
          const oldEncs = new Set(panel.encounters.map((e) => e.id));
          const newEncs = new Set(draft.encounters.map((e) => e.id));
          const addedEncs = [...newEncs].filter((id) => !oldEncs.has(id));
          const removedEncs = [...oldEncs].filter((id) => !newEncs.has(id));

          // per-encounter threshold-override diffs (e.g. ortho-0001's hard gates)
          const oldOverrides = new Map<string, number | undefined>(
            panel.encounters.flatMap((e) =>
              e.checks.map((c) => [`${e.id}/${c.id}`, c.threshold] as const),
            ),
          );
          const overrideChanges = draft.encounters.flatMap((e) =>
            e.checks
              .filter((c) => {
                const key = `${e.id}/${c.id}`;
                const old = oldOverrides.get(key);
                return old !== c.threshold && (old !== undefined || c.threshold !== undefined);
              })
              .map(
                (c) =>
                  `${e.id}/${c.id}: ${oldOverrides.get(`${e.id}/${c.id}`) ?? "(default)"} → ${c.threshold ?? "(default)"}`,
              ),
          );
          // manifest-level diffs (name/task/defaults/scoreRange)
          const manifestChanges: string[] = [];
          if (panel.manifest.name !== draft.name)
            manifestChanges.push(`name: ${panel.manifest.name} → ${draft.name}`);
          if (panel.manifest.task !== draft.task)
            manifestChanges.push(`task: ${panel.manifest.task} → ${draft.task}`);
          for (const [id, c] of newChecks) {
            const old = oldChecks.get(id);
            const oldRange =
              old && "scoreRange" in old
                ? (old as { scoreRange?: number[] }).scoreRange
                : undefined;
            const newRange =
              "scoreRange" in c ? (c as { scoreRange?: number[] }).scoreRange : undefined;
            if (JSON.stringify(oldRange) !== JSON.stringify(newRange)) {
              manifestChanges.push(
                `scoreRange ${id}: ${JSON.stringify(oldRange)} → ${JSON.stringify(newRange)}`,
              );
            }
          }

          console.log("\ndiff:");
          for (const t of thresholdChanges) console.log(`  ~ threshold ${t}`);
          for (const t of overrideChanges) console.log(`  ~ override ${t}`);
          for (const t of manifestChanges) console.log(`  ~ ${t}`);
          for (const id of addedChecks) console.log(`  + check ${id}`);
          for (const id of removedChecks) console.log(`  - check ${id}`);
          for (const id of addedEncs) console.log(`  + encounter ${id}`);
          for (const id of removedEncs) console.log(`  - encounter ${id}`);
          if (
            thresholdChanges.length +
              overrideChanges.length +
              manifestChanges.length +
              addedChecks.length +
              removedChecks.length +
              addedEncs.length +
              removedEncs.length ===
            0
          ) {
            console.log("  (no structural changes)");
          }
          // unconditional: the preview cannot see content edits
          console.log(
            "  note: prompt text, transcripts, FHIR, and YAML comments are regenerated — content-level changes are NOT shown above",
          );
          if (!opts.yes) {
            console.log("\nre-run with --yes to apply");
            return;
          }

          // atomic, surgical apply:
          // 1. backup = rename dir aside (same filesystem; restore on any failure).
          //    NOTE: a kill between rename and completion leaves <dir>.bak-<pid> —
          //    recover with `mv <dir>.bak-<pid> <dir>`.
          // 2. dir = backup MINUS panel.yaml/prompts/encounters (gold/, README, and
          //    everything else preserved verbatim), PLUS draft's versions; unknown
          //    files inside KEPT encounter dirs are also preserved.
          const backupDir = `${dir}.bak-${process.pid}`;
          if (existsSync(backupDir)) {
            throw new CliError(
              `stale backup ${backupDir} exists (interrupted earlier apply?) — inspect it, then restore with \`mv "${backupDir}" "${dir}"\` or delete it`,
              2,
            );
          }
          renameSync(dir, backupDir);
          const KNOWN_ENCOUNTER_FILES = new Set([
            "encounter.yaml",
            "transcript.md",
            "fhir.json",
            "reference.md",
          ]);
          try {
            mkdirSync(dir, { recursive: true });
            for (const dirent of readdirSync(backupDir, { recursive: true, withFileTypes: true })) {
              const rel = dirent.name.split(sep).join("/");
              if (
                rel === "panel.yaml" ||
                rel.startsWith("prompts/") ||
                rel.startsWith("encounters/")
              )
                continue;
              if (!dirent.isFile()) continue; // dirs are created on demand (EISDIR fix)
              const to = join(dir, rel);
              mkdirSync(dirname(to), { recursive: true });
              cpSync(join(backupDir, dirent.name), to);
            }
            writeFileSync(join(dir, "panel.yaml"), files.get("panel.yaml")!);
            for (const [rel, content] of files) {
              if (rel === "panel.yaml") continue;
              const target = join(dir, rel);
              mkdirSync(dirname(target), { recursive: true });
              writeFileSync(target, content);
            }
            // preserve unknown files inside KEPT encounter dirs (draft round-trips
            // only the 4 known files per encounter)
            for (const encId of draft.encounters.map((e) => e.id)) {
              const backupEncDir = join(backupDir, "encounters", encId);
              if (!existsSync(backupEncDir)) continue;
              for (const dirent of readdirSync(backupEncDir, {
                recursive: true,
                withFileTypes: true,
              })) {
                if (!dirent.isFile()) continue;
                const rel = dirent.name.split(sep).join("/");
                if (KNOWN_ENCOUNTER_FILES.has(rel)) continue;
                const to = join(dir, "encounters", encId, rel);
                mkdirSync(dirname(to), { recursive: true });
                cpSync(join(backupEncDir, dirent.name), to);
              }
            }
          } catch (e) {
            // same footgun guard as generate --force
            if (
              dir === resolve(".") ||
              dir === resolve("panels") ||
              dir === (process.env.HOME ?? "")
            ) {
              throw new CliError(`refusing to clean ${dir} during failed-apply recovery`, 2);
            }
            rmSync(dir, { recursive: true, force: true });
            try {
              renameSync(backupDir, dir);
            } catch (restoreError) {
              throw new CliError(
                `apply failed AND restore failed — your panel is intact at ${backupDir}; restore with \`mv "${backupDir}" "${dir}"\`: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
              );
            }
            throw new CliError(
              `apply failed — original panel restored: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
          rmSync(backupDir, { recursive: true, force: true });
          console.log(`\napplied to ${dir} (backup removed; gold/ and other files preserved)`);
        } finally {
          rmSync(staging, { recursive: true, force: true });
        }
      },
    );

  for (const cmd of ["cases"] as const) {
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
