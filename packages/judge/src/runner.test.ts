import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CheckRecordSchema, RunRecordSchema, type ValidatedPanel } from "@paneldx/core";
import { describe, expect, it } from "vitest";

import { runPanel } from "./runner.ts";
import type { CompletionRequest, CompletionResult, LlmClient } from "./types.ts";

/** minimal two-check panel fixture (1 deterministic, 1 rubric), 1–2 encounters */
function makePanel(twoEncounters = false): ValidatedPanel {
  const root = mkdtempSync(join(tmpdir(), "paneldx-runner-"));
  const dir = join(root, "panels", "test-panel");
  mkdirSync(join(dir, "prompts"), { recursive: true });
  writeFileSync(
    join(dir, "prompts", "rubric.md"),
    "Grade.\nFACTS:\n{{FACTS}}\nNOTE:\n{{OUTPUT}}\nJSON {score, rationale}",
  );

  const encounters: ValidatedPanel["encounters"] = [
    {
      id: "enc-0001",
      summary: "s",
      labels: { specialty: "orthopedics" },
      inputs: { transcript: "./transcript.md" },
      facts: { medicationsInChart: ["ibuprofen 400mg PRN"] },
      checks: [{ id: "no-hallucinated-meds" }, { id: "some-rubric", threshold: 0.9 }],
      origin: "hand-authored",
      reviewStatus: "author-reviewed",
    },
  ];
  const enc1Dir = join(dir, "encounters", "enc-0001");
  mkdirSync(enc1Dir, { recursive: true });
  writeFileSync(join(enc1Dir, "transcript.md"), "patient: right knee pain");

  if (twoEncounters) {
    encounters.push({
      id: "enc-0002",
      summary: "s",
      labels: { specialty: "cardiology" },
      inputs: { transcript: "./transcript.md" },
      facts: { medicationsInChart: ["ibuprofen 400mg PRN"] },
      checks: [{ id: "no-hallucinated-meds" }, { id: "some-rubric" }],
      origin: "hand-authored",
      reviewStatus: "author-reviewed",
    });
    const enc2Dir = join(dir, "encounters", "enc-0002");
    mkdirSync(enc2Dir, { recursive: true });
    writeFileSync(join(enc2Dir, "transcript.md"), "target-fail");
  }

  return {
    dir,
    manifest: {
      id: "test-panel",
      name: "Test",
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
        {
          id: "some-rubric",
          type: "llm-rubric",
          prompt: "./prompts/rubric.md",
          taxonomy: "hallucination",
          description: "d",
          defaultThreshold: 0.8,
        },
      ],
    },
    encounters,
  };
}

function judgeClient(score: number): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      return {
        value: { score, rationale: "ok" } as T,
        raw: "{}",
        usage: { inputTokens: 10, outputTokens: 5 },
        model: req.model,
        costUsd: 0.000001,
      };
    },
  };
}

async function withMockTarget(note: string, fn: (url: string) => Promise<void>): Promise<void> {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (body.includes("target-fail")) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("boom");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "x",
          object: "chat.completion",
          created: 0,
          model: "target",
          choices: [
            { index: 0, message: { role: "assistant", content: note }, finish_reason: "stop" },
          ],
        }),
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    server.close();
  }
}

const NOW = () => new Date("2026-12-30T00:00:00Z");

describe("runPanel", () => {
  it("passes a good note; records validate against the results schemas", async () => {
    const panel = makePanel();
    await withMockTarget("Medications: ibuprofen 400mg PRN. Plan: rest.", async (url) => {
      const { run, checks } = await runPanel(panel, {
        targetUrl: url,
        llm: { client: judgeClient(1), model: "judge-m" },
        now: NOW,
      });

      expect(RunRecordSchema.parse(run)).toMatchObject({
        totals: { encounters: 1, checks: 2, passed: 2, failed: 0, errors: 0 },
      });
      expect(run.runId).toBeTruthy();
      expect(run.durationMs).toBe(0);
      expect(run.totals.costUsd).toBeCloseTo(0.000001);
      for (const record of checks) {
        expect(CheckRecordSchema.parse(record)).toBeDefined();
        expect(record.runId).toBe(run.runId);
        expect(record.ts).toBe("2026-12-30T00:00:00.000Z");
      }

      const det = checks.find((c) => c.checkType === "deterministic");
      expect(det).toMatchObject({ score: 1, threshold: 1.0, pass: true });
      const rub = checks.find((c) => c.checkType === "llm-rubric");
      expect(rub).toMatchObject({ score: 1, threshold: 0.9, pass: true, judgeModel: "judge-m" });
    });
  });

  it("fails a note with an unlisted med; rubric override threshold applies", async () => {
    const panel = makePanel();
    await withMockTarget("Medications: lisinopril 10mg daily.", async (url) => {
      const { run, checks } = await runPanel(panel, {
        targetUrl: url,
        llm: { client: judgeClient(0.85), model: "judge-m" }, // 0.85 < 0.9 override → fail
        now: NOW,
      });

      expect(run.totals).toMatchObject({ passed: 0, failed: 2, errors: 0 });
      const det = checks.find((c) => c.checkType === "deterministic");
      expect(det).toMatchObject({ score: 0, pass: false });
      expect(det?.detail).toContain("lisinopril");
      const rub = checks.find((c) => c.checkType === "llm-rubric");
      expect(rub).toMatchObject({ score: 0.85, threshold: 0.9, pass: false });
    });
  });

  it("records a failed target call per encounter and completes the run", async () => {
    const panel = makePanel(true);
    await withMockTarget("Medications: ibuprofen 400mg PRN.", async (url) => {
      const { run, checks } = await runPanel(panel, {
        targetUrl: url,
        llm: { client: judgeClient(1), model: "judge-m" },
        now: NOW,
      });

      // enc-0001 passes both; enc-0002's target call 500s → both its checks recorded failed
      expect(run.totals).toMatchObject({
        encounters: 2,
        checks: 4,
        passed: 2,
        failed: 2,
        errors: 1,
      });
      const errored = checks.filter((c) => c.encounterId === "enc-0002");
      expect(errored).toHaveLength(2);
      for (const record of errored) {
        expect(record).toMatchObject({ score: 0, pass: false });
        expect(record.detail).toContain("target error:");
      }
      // the good encounter's results are preserved, not lost
      expect(checks.filter((c) => c.encounterId === "enc-0001").every((c) => c.pass)).toBe(true);
    });
  });

  it("throws when rubric checks exist but no LLM client is provided", async () => {
    const panel = makePanel();
    await expect(runPanel(panel, { targetUrl: "http://127.0.0.1:1" })).rejects.toThrow(
      "no LLM client",
    );
  });
});
