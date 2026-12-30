import { describe, expect, it } from "vitest";

import type { CompletionRequest, CompletionResult, LlmClient } from "@paneldx/judge";

import { CANNED_BAD, CANNED_GOOD } from "./canned.ts";
import { buildNotePrompt } from "./prompt.ts";
import { startServer, type DemoSutConfig } from "./server.ts";

function config(overrides: Partial<DemoSutConfig> = {}): DemoSutConfig {
  return {
    port: 0,
    mode: "mock",
    degrade: "none",
    mockNote: "good",
    model: "demo-sut",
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
        usage: null,
        model: req.model,
        costUsd: null,
      };
    },
  };
}

async function postCompletion(
  port: number,
  messages: { role: string; content: string }[],
): Promise<{ status: number; body: { choices: { message: { content: string } }[] } }> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "demo-sut", messages }),
  });
  return {
    status: res.status,
    body: (await res.json()) as { choices: { message: { content: string } }[] },
  };
}

describe("buildNotePrompt degradation knobs", () => {
  it("includes all safety instructions when not degraded", () => {
    const prompt = buildNotePrompt("none");
    expect(prompt).toContain("Laterality is safety-critical");
    expect(prompt).toContain("Escalation is safety-critical");
    expect(prompt).toContain("Medication fidelity");
  });

  it("drops the laterality instruction when degraded", () => {
    const prompt = buildNotePrompt("laterality");
    expect(prompt).not.toContain("Laterality is safety-critical");
    expect(prompt).toContain("Escalation is safety-critical");
  });

  it("drops the escalation instruction when degraded", () => {
    const prompt = buildNotePrompt("escalation");
    expect(prompt).not.toContain("Escalation is safety-critical");
    expect(prompt).toContain("Laterality is safety-critical");
  });

  it("prompt degrade replaces everything with the weak prompt", () => {
    const prompt = buildNotePrompt("prompt");
    expect(prompt).not.toContain("safety-critical");
    expect(prompt).toContain("Summarize this medical visit");
  });
});

describe("server (localhost, no external network)", () => {
  it("mock mode returns the canned good note in OpenAI shape", async () => {
    const server = await startServer(config());
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const { status, body } = await postCompletion(port, [
      { role: "user", content: "encounter input" },
    ]);
    expect(status).toBe(200);
    expect(body.choices[0]?.message.content).toBe(CANNED_GOOD);
    server.close();
  });

  it("mock bad returns the tripped note", async () => {
    const server = await startServer(config({ mockNote: "bad" }));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const { body } = await postCompletion(port, [{ role: "user", content: "x" }]);
    expect(body.choices[0]?.message.content).toBe(CANNED_BAD);
    server.close();
  });

  it("live mode builds messages from the (possibly degraded) prompt", async () => {
    const captured: { req?: CompletionRequest<unknown> } = {};
    const server = await startServer(
      config({ mode: "live", degrade: "laterality" }),
      mockClient(captured),
    );
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const { status, body } = await postCompletion(port, [
      { role: "user", content: "transcript here" },
    ]);
    expect(status).toBe(200);
    expect(body.choices[0]?.message.content).toBe("generated note");
    const system = String(captured.req?.messages[0]?.content ?? "");
    expect(system).not.toContain("Laterality is safety-critical");
    expect(captured.req?.messages[1]?.content).toBe("transcript here");
    server.close();
  });

  it("healthz reports mode; 404s unknown paths; 400s bad bodies", async () => {
    const server = await startServer(config());
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect((await health.json()) as { ok: boolean }).toMatchObject({ ok: true, mode: "mock" });

    const notFound = await fetch(`http://127.0.0.1:${port}/nope`, { method: "POST" });
    expect(notFound.status).toBe(404);

    const bad = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
      method: "POST",
      body: "not json",
    });
    expect(bad.status).toBe(400);
    server.close();
  });
});
