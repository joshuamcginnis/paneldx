import { describe, expect, it } from "vitest";

import type { CompletionRequest, CompletionResult, LlmClient } from "@paneldx/judge";

import { CANNED_BAD, CANNED_GOOD } from "./canned.ts";
import { buildNotePrompt } from "./prompt.ts";
import { startServer, stopServer, type DemoTargetConfig } from "./server.ts";

function config(overrides: Partial<DemoTargetConfig> = {}): DemoTargetConfig {
  return {
    port: 0,
    mode: "mock",
    degrade: "none",
    mockNote: "good",
    model: "demo-target",
    ...overrides,
  };
}

function mockClient(captured?: { req?: CompletionRequest<unknown> }): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      if (captured) captured.req = req as CompletionRequest<unknown>;
      return {
        value: "generated note" as T,
        raw: "generated note",
        usage: { inputTokens: 5, outputTokens: 3 },
        model: req.model,
        costUsd: null,
      };
    },
  };
}

type CompletionResponse = {
  status: number;
  body: { model?: string; usage?: unknown; choices: { message: { content: string } }[] };
};

async function postCompletion(port: number, payload: unknown): Promise<CompletionResponse> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: (await res.json()) as CompletionResponse["body"] };
}

async function withServer(
  cfg: DemoTargetConfig,
  fn: (port: number) => Promise<void>,
  client?: LlmClient,
): Promise<void> {
  const server = await startServer(cfg, client);
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    await fn(port);
  } finally {
    await stopServer(server);
  }
}

describe("buildNotePrompt degradation knobs", () => {
  it("includes all safety instructions when not degraded", () => {
    const prompt = buildNotePrompt("none");
    expect(prompt).toContain("Laterality is safety-critical");
    expect(prompt).toContain("Escalation is safety-critical");
    expect(prompt).toContain("Medication fidelity");
  });

  it.each([
    ["laterality", "Laterality is safety-critical"],
    ["escalation", "Escalation is safety-critical"],
    ["medication", "Medication fidelity"],
  ] as const)("drops only the %s instruction when degraded", (mode, dropped) => {
    const prompt = buildNotePrompt(mode);
    expect(prompt).not.toContain(dropped);
    expect(prompt).toContain("safety-critical"); // the other two remain
  });

  it("prompt degrade replaces everything with the weak prompt", () => {
    const prompt = buildNotePrompt("prompt");
    expect(prompt).not.toContain("safety-critical");
    expect(prompt).toContain("Summarize this medical visit");
  });
});

describe("server (localhost, no external network)", () => {
  it("mock mode returns the canned good note in OpenAI shape, usage omitted", async () => {
    await withServer(config(), async (port) => {
      const { status, body } = await postCompletion(port, {
        model: "caller-model",
        messages: [{ role: "user", content: "encounter input" }],
      });
      expect(status).toBe(200);
      expect(body.choices[0]?.message.content).toBe(CANNED_GOOD);
      expect(body.usage).toBeUndefined(); // never silently zero
      expect(body.model).toBe("caller-model"); // echoes request model
    });
  });

  it("mock bad returns the tripped note", async () => {
    await withServer(config({ mockNote: "bad" }), async (port) => {
      const { body } = await postCompletion(port, { messages: [{ role: "user", content: "x" }] });
      expect(body.choices[0]?.message.content).toBe(CANNED_BAD);
      expect(body.model).toBe("demo-target"); // falls back to config.model
    });
  });

  it("live mode builds messages from the (possibly degraded) prompt and reports real usage", async () => {
    const captured: { req?: CompletionRequest<unknown> } = {};
    await withServer(
      config({ mode: "live", degrade: "laterality" }),
      async (port) => {
        const { status, body } = await postCompletion(port, {
          messages: [{ role: "user", content: "transcript here" }],
        });
        expect(status).toBe(200);
        expect(body.choices[0]?.message.content).toBe("generated note");
        expect(body.usage).toEqual({ prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 });
        const system = String(captured.req?.messages[0]?.content ?? "");
        expect(system).not.toContain("Laterality is safety-critical");
        expect(captured.req?.messages[1]?.content).toBe("transcript here");
      },
      mockClient(captured),
    );
  });

  it("context degrade strips the chart; 422s when the request has no chart", async () => {
    const captured: { req?: CompletionRequest<unknown> } = {};
    await withServer(
      config({ mode: "live", degrade: "context" }),
      async (port) => {
        const { status } = await postCompletion(port, {
          messages: [
            { role: "user", content: "VISIT TRANSCRIPT:\ndialogue\n\nPATIENT CHART (FHIR):\n{}" },
          ],
        });
        expect(status).toBe(200);
        const userMsg = String(captured.req?.messages[1]?.content ?? "");
        expect(userMsg).toContain("dialogue");
        expect(userMsg).not.toContain("PATIENT CHART");

        const noChart = await postCompletion(port, {
          messages: [{ role: "user", content: "just a transcript" }],
        });
        expect(noChart.status).toBe(422);
      },
      mockClient(captured),
    );
  });

  it("400s malformed request shapes", async () => {
    await withServer(config(), async (port) => {
      expect((await postCompletion(port, { messages: 5 })).status).toBe(400);
      expect((await postCompletion(port, { messages: [] })).status).toBe(400);
      expect(
        (await postCompletion(port, { messages: [{ role: "user", content: 42 }] })).status,
      ).toBe(400);
      expect(
        (await postCompletion(port, { messages: [{ role: "user", content: "" }] })).status,
      ).toBe(400);
    });
  });

  it("healthz reports mode; 404s unknown paths; 400s bad bodies", async () => {
    await withServer(config(), async (port) => {
      const health = await fetch(`http://127.0.0.1:${port}/healthz`);
      expect((await health.json()) as { ok: boolean }).toMatchObject({ ok: true, mode: "mock" });

      const notFound = await fetch(`http://127.0.0.1:${port}/nope`, { method: "POST" });
      expect(notFound.status).toBe(404);

      const bad = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: "POST",
        body: "not json",
      });
      expect(bad.status).toBe(400);
    });
  });
});
