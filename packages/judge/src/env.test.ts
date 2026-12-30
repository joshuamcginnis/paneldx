import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { llmConfigFromEnv } from "./env.ts";

const VARS = [
  "PANELDX_LLM_API_KEY",
  "PANELDX_LLM_BASE_URL",
  "PANELDX_LLM_MODEL",
  "PANELDX_LLM_INPUT_PRICE_PER_M",
  "PANELDX_LLM_OUTPUT_PRICE_PER_M",
] as const;

const saved: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const v of VARS) saved[v] = process.env[v];
});

function setEnv(overrides: Record<string, string | undefined>) {
  for (const v of VARS) delete process.env[v];
  Object.assign(process.env, overrides);
}

afterEach(() => {
  for (const v of VARS) {
    if (saved[v] === undefined) delete process.env[v];
    else process.env[v] = saved[v];
  }
});

describe("llmConfigFromEnv", () => {
  it("reads required vars and no prices by default", () => {
    setEnv({
      PANELDX_LLM_API_KEY: "k",
      PANELDX_LLM_BASE_URL: "https://x.test/v1",
      PANELDX_LLM_MODEL: "m",
    });
    const config = llmConfigFromEnv();
    expect(config).toEqual({ apiKey: "k", baseURL: "https://x.test/v1", model: "m", prices: null });
  });

  it("throws naming the missing var", () => {
    setEnv({});
    expect(() => llmConfigFromEnv()).toThrow("PANELDX_LLM_API_KEY");
  });

  it("uses the model fallback only when PANELDX_LLM_MODEL is unset", () => {
    setEnv({ PANELDX_LLM_API_KEY: "k", PANELDX_LLM_BASE_URL: "u" });
    expect(llmConfigFromEnv("panel-model").model).toBe("panel-model");

    setEnv({ PANELDX_LLM_API_KEY: "k", PANELDX_LLM_BASE_URL: "u", PANELDX_LLM_MODEL: "env-model" });
    expect(llmConfigFromEnv("panel-model").model).toBe("env-model");

    setEnv({ PANELDX_LLM_API_KEY: "k", PANELDX_LLM_BASE_URL: "u" });
    expect(() => llmConfigFromEnv()).toThrow("PANELDX_LLM_MODEL");
  });

  it("parses prices when both are set, rejects partial/garbage", () => {
    setEnv({
      PANELDX_LLM_API_KEY: "k",
      PANELDX_LLM_BASE_URL: "u",
      PANELDX_LLM_MODEL: "m",
      PANELDX_LLM_INPUT_PRICE_PER_M: "0.15",
      PANELDX_LLM_OUTPUT_PRICE_PER_M: "0.6",
    });
    expect(llmConfigFromEnv().prices).toEqual({ inputPerM: 0.15, outputPerM: 0.6 });

    setEnv({
      PANELDX_LLM_API_KEY: "k",
      PANELDX_LLM_BASE_URL: "u",
      PANELDX_LLM_MODEL: "m",
      PANELDX_LLM_INPUT_PRICE_PER_M: "0.15",
    });
    expect(llmConfigFromEnv().prices).toBeNull();

    setEnv({
      PANELDX_LLM_API_KEY: "k",
      PANELDX_LLM_BASE_URL: "u",
      PANELDX_LLM_MODEL: "m",
      PANELDX_LLM_INPUT_PRICE_PER_M: "abc",
      PANELDX_LLM_OUTPUT_PRICE_PER_M: "1",
    });
    expect(() => llmConfigFromEnv()).toThrow("PANELDX_LLM_INPUT_PRICE_PER_M");
  });
});
