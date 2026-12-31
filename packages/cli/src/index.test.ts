import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stringify } from "yaml";

import { buildProgram, CliError } from "./index.ts";

const TAXONOMY = {
  version: "0.1.0",
  entries: [{ id: "hallucination", name: "H", definition: "d", example: "e" }],
};

const MANIFEST = {
  id: "test-panel",
  name: "Test Panel",
  description: "d",
  schemaVersion: "0.1.0",
  version: "0.1.0",
  task: "test-task",
  checks: [
    {
      id: "no-hallucinated-meds",
      type: "deterministic",
      kind: "medication-not-in-chart",
      taxonomy: "hallucination",
      description: "d",
      defaultThreshold: 1.0,
    },
  ],
};

const ENCOUNTER = {
  id: "enc-0001",
  summary: "s",
  labels: { specialty: "orthopedics" },
  inputs: { transcript: "./transcript.md" },
  facts: { medicationsInChart: ["ibuprofen"] },
  checks: [{ id: "no-hallucinated-meds" }],
  origin: "hand-authored",
  reviewStatus: "author-reviewed",
};

function makePanel(): { panelDir: string } {
  const root = mkdtempSync(join(tmpdir(), "paneldx-cli-test-"));
  writeFileSync(join(root, "taxonomy.yaml"), stringify(TAXONOMY));
  const panelDir = join(root, "panels", "test-panel");
  const encDir = join(panelDir, "encounters", "enc-0001");
  mkdirSync(encDir, { recursive: true });
  writeFileSync(join(panelDir, "panel.yaml"), stringify(MANIFEST));
  writeFileSync(join(encDir, "encounter.yaml"), stringify(ENCOUNTER));
  writeFileSync(join(encDir, "transcript.md"), "dialogue");
  return { panelDir };
}

let logs: string[];
let errs: string[];

beforeEach(() => {
  logs = [];
  errs = [];
  vi.spyOn(console, "log").mockImplementation((m?: unknown) => logs.push(String(m)));
  vi.spyOn(console, "error").mockImplementation((m?: unknown) => errs.push(String(m)));
});

afterEach(() => vi.restoreAllMocks());

describe("paneldx validate", () => {
  it("exits clean on a valid panel", async () => {
    const { panelDir } = makePanel();
    await buildProgram().parseAsync(["node", "paneldx", "validate", panelDir]);
    expect(logs.join("\n")).toContain(`PASS ${panelDir} valid`);
  });

  it("throws CliError on an invalid panel", async () => {
    const missing = join(tmpdir(), "paneldx-does-not-exist");
    await expect(
      buildProgram().parseAsync(["node", "paneldx", "validate", missing]),
    ).rejects.toThrow(CliError);
  });

  it("--json prints machine-readable diagnostics", async () => {
    const missing = join(tmpdir(), "paneldx-does-not-exist");
    await expect(
      buildProgram().parseAsync(["node", "paneldx", "validate", missing, "--json"]),
    ).rejects.toThrow(CliError);
    const parsed = JSON.parse(logs.join(""));
    expect(parsed.valid).toBe(false);
    expect(parsed.diagnostics.length).toBeGreaterThan(0);
  });
});

describe("paneldx run", () => {
  it("defaults --target to the demo address and notes it", async () => {
    const { panelDir } = makePanel();
    // no --target: proceeds against the default (never a code-2 usage error); whether the
    // run then succeeds or fails depends on the environment, so assert the note + not-2.
    // --out keeps a live demo-target from writing results into the repo.
    try {
      await buildProgram().parseAsync([
        "node",
        "paneldx",
        "run",
        panelDir,
        "--out",
        join(tmpdir(), "paneldx-test-results.jsonl"),
      ]);
    } catch (e) {
      expect((e as CliError).code ?? 1).not.toBe(2);
    }
    expect(logs.join("\n")).toContain("no --target given; using http://127.0.0.1:8787");
  });

  it("runs a deterministic-only panel against a mock target and writes results.jsonl", async () => {
    const { panelDir } = makePanel();
    const { createServer } = await import("node:http");
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 0,
          model: "target",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "Medications: ibuprofen. Plan: rest." },
              finish_reason: "stop",
            },
          ],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, r));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const out = join(mkdtempSync(join(tmpdir(), "paneldx-cli-run-")), "results.jsonl");

    try {
      await buildProgram().parseAsync([
        "node",
        "paneldx",
        "run",
        panelDir,
        "--target",
        `http://127.0.0.1:${port}`,
        "--out",
        out,
      ]);
      const lines = readFileSync(out, "utf8").trim().split("\n");
      expect(lines).toHaveLength(2); // run header + 1 check
      expect(JSON.parse(lines[0] ?? "")).toMatchObject({
        type: "run",
        totals: { passed: 1, failed: 0 },
      });
      expect(JSON.parse(lines[1] ?? "")).toMatchObject({
        type: "check",
        checkId: "no-hallucinated-meds",
        pass: true,
      });
      expect(logs.join("\n")).toContain("1/1 checks passed");
    } finally {
      server.close();
    }
  });

  it("--dry-run prints the execution plan", async () => {
    const { panelDir } = makePanel();
    await buildProgram().parseAsync(["node", "paneldx", "run", panelDir, "--dry-run"]);
    const out = logs.join("\n");
    expect(out).toContain("panel test-panel v0.1.0");
    expect(out).toContain("executions: 1 (1 deterministic, 0 llm-rubric)");
  });
});

describe("paneldx run: env and entrypoint", () => {
  it("errors clearly when rubric checks exist but PANELDX_LLM_* is unset", async () => {
    const root = mkdtempSync(join(tmpdir(), "paneldx-cli-rubric-"));
    writeFileSync(join(root, "taxonomy.yaml"), stringify(TAXONOMY));
    const panelDir = join(root, "panels", "test-panel");
    const encDir = join(panelDir, "encounters", "enc-0001");
    mkdirSync(encDir, { recursive: true });
    mkdirSync(join(panelDir, "prompts"), { recursive: true });
    writeFileSync(
      join(panelDir, "panel.yaml"),
      stringify({
        ...MANIFEST,
        checks: [
          ...MANIFEST.checks,
          {
            id: "some-rubric",
            type: "llm-rubric",
            prompt: "./prompts/rubric.md",
            taxonomy: "hallucination",
            description: "d",
            defaultThreshold: 0.8,
          },
        ],
      }),
    );
    writeFileSync(join(panelDir, "prompts", "rubric.md"), "Grade {{OUTPUT}}");
    writeFileSync(join(encDir, "encounter.yaml"), stringify(ENCOUNTER));
    writeFileSync(join(encDir, "transcript.md"), "dialogue");

    const saved = { ...process.env };
    delete process.env.PANELDX_LLM_API_KEY;
    delete process.env.PANELDX_LLM_BASE_URL;
    delete process.env.PANELDX_LLM_MODEL;
    try {
      await expect(
        buildProgram().parseAsync([
          "node",
          "paneldx",
          "run",
          panelDir,
          "--target",
          "http://127.0.0.1:1",
        ]),
      ).rejects.toMatchObject({ message: expect.stringContaining("PANELDX_LLM_API_KEY") });
    } finally {
      process.env = saved;
    }
  });

  it("entrypoint defaults --target with a note; never a usage error; no stack trace", () => {
    const { panelDir } = makePanel();
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "index.ts"),
        "run",
        panelDir,
        "--out",
        join(tmpdir(), "paneldx-test-results.jsonl"),
      ],
      {
        cwd: tmpdir(), // no .env here
        env: { PATH: process.env.PATH ?? "" },
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    // environment-independent: a live demo-target on :8787 makes the run succeed,
    // otherwise it fails at the target connect; either way it's not a usage error
    expect(result.status).not.toBe(2);
    expect(result.stdout).toContain("no --target given; using http://127.0.0.1:8787");
    expect(result.stderr).not.toMatch(/\n\s+at \S+/); // no stack frames
  });
});

describe("not-implemented commands", () => {
  it.each(["cases"])("%s exits with code 2", async (cmd) => {
    await expect(buildProgram().parseAsync(["node", "paneldx", cmd])).rejects.toMatchObject({
      code: 2,
    });
  });
});
