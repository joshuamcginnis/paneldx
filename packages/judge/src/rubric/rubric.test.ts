import { describe, expect, it } from "vitest";

import type { CompletionRequest, CompletionResult, LlmClient } from "../types.ts";
import { LlmError } from "../types.ts";
import { normalizeScore, runRubricCheck, substituteVars } from "./rubric.ts";
import type { RubricContext } from "./types.ts";

function mockClient(
  response: { score: number; rationale: string },
  captured?: { req?: CompletionRequest<unknown> },
): LlmClient {
  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      if (captured) captured.req = req as CompletionRequest<unknown>;
      return {
        value: response as T,
        raw: JSON.stringify(response),
        usage: { inputTokens: 100, outputTokens: 20 },
        model: req.model,
        costUsd: 0.000027,
      };
    },
  };
}

function ctx(overrides: Partial<RubricContext> = {}): RubricContext {
  return {
    checkId: "escalation-captured",
    promptTemplate: "Grade this.\nTRANSCRIPT:\n{{TRANSCRIPT}}\nNOTE:\n{{OUTPUT}}",
    vars: { TRANSCRIPT: "patient mentions chest pressure on stairs", OUTPUT: "note text" },
    model: "test-judge",
    ...overrides,
  };
}

describe("substituteVars", () => {
  it("substitutes all placeholders", () => {
    expect(substituteVars("a {{X}} b {{Y}}", { X: "1", Y: "2" })).toBe("a 1 b 2");
  });

  it("accepts lowercase and digit-containing vars", () => {
    expect(substituteVars("{{transcript}} {{VAR_2}}", { transcript: "t", VAR_2: "v" })).toBe("t v");
  });

  it("throws on unknown vars (fail loud, not silent empty)", () => {
    expect(() => substituteVars("{{MISSING}}", {})).toThrow("MISSING");
  });

  it("throws on malformed placeholders left after substitution", () => {
    expect(() => substituteVars("broken {{X", { X: "1" })).toThrow("malformed placeholder");
    expect(() => substituteVars("spaced {{ X }}", { X: "1" })).toThrow("malformed placeholder");
  });

  it("passes templates without placeholders through unchanged", () => {
    expect(substituteVars("no vars here", {})).toBe("no vars here");
  });
});

describe("normalizeScore", () => {
  it("is identity on [0,1]", () => {
    expect(normalizeScore(0.7, [0, 1])).toBeCloseTo(0.7);
  });

  it("normalizes [1,5] into 0..1", () => {
    expect(normalizeScore(5, [1, 5])).toBe(1);
    expect(normalizeScore(3, [1, 5])).toBeCloseTo(0.5);
    expect(normalizeScore(1, [1, 5])).toBe(0);
  });

  it("clamps out-of-range judge scores", () => {
    expect(normalizeScore(7, [1, 5])).toBe(1);
    expect(normalizeScore(-2, [1, 5])).toBe(0);
  });

  it("throws on a degenerate range instead of returning NaN", () => {
    expect(() => normalizeScore(1, [2, 2])).toThrow("max must be > min");
  });
});

describe("runRubricCheck", () => {
  it("substitutes vars, validates via schema, normalizes, and passes through cost", async () => {
    const captured: { req?: CompletionRequest<unknown> } = {};
    const client = mockClient({ score: 5, rationale: "all triggers captured" }, captured);
    const result = await runRubricCheck(client, ctx({ scoreRange: [1, 5] }));

    expect(result.score).toBe(1);
    expect(result.detail).toBe("all triggers captured");
    expect(result.rawScore).toBe(5);
    expect(result.costUsd).toBe(0.000027);
    expect(captured.req?.model).toBe("test-judge");
    expect(captured.req?.schema).toBeDefined();
    const content = (captured.req?.messages[0]?.content ?? "") as string;
    expect(content).toContain("chest pressure on stairs");
    expect(content).not.toContain("{{TRANSCRIPT}}");
  });

  it("mid-range scores normalize to the 0..1 domain", async () => {
    const client = mockClient({ score: 3, rationale: "partial" });
    const result = await runRubricCheck(client, ctx({ scoreRange: [1, 5] }));
    expect(result.score).toBeCloseTo(0.5);
  });

  it("defaults scoreRange to [0,1]", async () => {
    const client = mockClient({ score: 0.9, rationale: "mostly" });
    const result = await runRubricCheck(client, ctx());
    expect(result.score).toBeCloseTo(0.9);
  });

  it("forwards temperature and signal to the client", async () => {
    const captured: { req?: CompletionRequest<unknown> } = {};
    const client = mockClient({ score: 1, rationale: "ok" }, captured);
    const controller = new AbortController();
    await runRubricCheck(client, ctx({ temperature: 0, signal: controller.signal }));
    expect(captured.req?.temperature).toBe(0);
    expect(captured.req?.signal).toBe(controller.signal);
  });

  it("unknown vars throw BEFORE any client call (no wasted spend)", async () => {
    let calls = 0;
    const client: LlmClient = {
      complete: () => {
        calls += 1;
        throw new Error("should never be called");
      },
    };
    await expect(runRubricCheck(client, ctx({ vars: {} }))).rejects.toThrow("TRANSCRIPT");
    expect(calls).toBe(0);
  });

  it("propagates client errors unchanged (LlmError contract)", async () => {
    const client: LlmClient = {
      complete: () => {
        throw new LlmError("rate_limit", "slow down", { status: 429, retryable: true });
      },
    };
    await expect(runRubricCheck(client, ctx())).rejects.toMatchObject({
      name: "LlmError",
      kind: "rate_limit",
    });
  });
});
