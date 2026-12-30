import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createAiSdkClient } from "./ai-sdk-client.ts";
import { LlmError } from "./types.ts";

const BASE_URL = "https://llm.example.test/v1";
const API_KEY = "test-key";

function openAiResponse(content: string, usage = { prompt_tokens: 12, completion_tokens: 4 }) {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion",
      created: 0,
      model: "test-model",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function lastRequestBody(mock: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const [, init] = mock.mock.calls.at(-1) as [string, RequestInit];
  return JSON.parse(String(init.body));
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  // new Response per call — bodies are single-use
  fetchMock = vi.fn().mockImplementation(() => Promise.resolve(openAiResponse("hello")));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

describe("createAiSdkClient", () => {
  it("sends requests to the configured OpenAI-compatible endpoint", async () => {
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });
    const result = await client.complete({
      model: "test-model",
      messages: [{ role: "user", content: "hi" }],
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${BASE_URL}/chat/completions`);
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(lastRequestBody(fetchMock).model).toBe("test-model");
    expect(result.value).toBe("hello");
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 4 });
  });

  it("constrains and validates structured output against the zod schema", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(openAiResponse('{"score":1,"rationale":"captured"}')),
    );
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });
    const schema = z.object({ score: z.number(), rationale: z.string() });

    const result = await client.complete({
      model: "test-model",
      messages: [{ role: "user", content: "grade this" }],
      schema,
    });

    const body = lastRequestBody(fetchMock);
    // SDK picks json_schema (structured outputs) or json_object + prompt fallback
    expect(["json_schema", "json_object"]).toContain(
      (body.response_format as { type: string }).type,
    );
    expect(result.value).toEqual({ score: 1, rationale: "captured" });
  });

  it("rejects structured output that fails schema validation", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(openAiResponse('{"score":"not-a-number"}')));
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });

    await expect(
      client.complete({
        model: "test-model",
        messages: [{ role: "user", content: "grade" }],
        schema: z.object({ score: z.number() }),
      }),
    ).rejects.toThrow();
  });

  it("computes cost from usage when prices are configured, null otherwise", async () => {
    const priced = createAiSdkClient({
      apiKey: API_KEY,
      baseURL: BASE_URL,
      prices: { inputPerM: 0.15, outputPerM: 0.6 },
    });
    const withCost = await priced.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(withCost.costUsd).toBeCloseTo((12 * 0.15 + 4 * 0.6) / 1_000_000, 10);

    const unpriced = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });
    const noCost = await unpriced.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(noCost.costUsd).toBeNull();
  });

  it("retries a 500 then succeeds (fake timers — no real backoff)", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockImplementationOnce(() => Promise.resolve(new Response("server error", { status: 500 })))
      .mockImplementationOnce(() => Promise.resolve(openAiResponse("recovered")));
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });

    const pending = client.complete({ model: "m", messages: [{ role: "user", content: "x" }] });
    await vi.advanceTimersByTimeAsync(10_000);
    const result = await pending;
    expect(result.value).toBe("recovered");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("does not retry a 401 and maps it to LlmError kind=auth", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response("bad key", { status: 401 })));
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });

    await expect(
      client.complete({ model: "m", messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({
      name: "LlmError",
      kind: "auth",
      retryable: false,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("maps schema-validation failures to LlmError", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(openAiResponse('{"score":"not-a-number"}')));
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });

    await expect(
      client.complete({
        model: "m",
        messages: [{ role: "user", content: "grade" }],
        schema: z.object({ score: z.number() }),
      }),
    ).rejects.toBeInstanceOf(LlmError);
  });

  it("usage is null (not $0.00) when the provider omits token counts", async () => {
    fetchMock.mockImplementation(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            id: "chatcmpl-1",
            object: "chat.completion",
            created: 0,
            model: "m",
            choices: [
              { index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
    const client = createAiSdkClient({
      apiKey: API_KEY,
      baseURL: BASE_URL,
      prices: { inputPerM: 1, outputPerM: 1 },
    });

    const result = await client.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
    });
    expect(result.usage).toBeNull();
    expect(result.costUsd).toBeNull();
  });

  it("passes temperature through to the request body", async () => {
    const client = createAiSdkClient({ apiKey: API_KEY, baseURL: BASE_URL });
    await client.complete({
      model: "m",
      messages: [{ role: "user", content: "x" }],
      temperature: 0,
    });
    expect(lastRequestBody(fetchMock).temperature).toBe(0);
  });
});
