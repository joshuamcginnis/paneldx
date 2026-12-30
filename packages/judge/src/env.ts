import type { Prices } from "./types.ts";

export type LlmEnvConfig = {
  apiKey: string;
  baseURL: string;
  model: string;
  prices: Prices | null;
};

function required(name: string): string {
  const value = process.env[name];
  if (!value)
    throw new Error(`missing env var ${name} — copy .env.example to .env and set PANELDX_LLM_*`);
  return value;
}

function optionalPrice(name: string): number | undefined {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0)
    throw new Error(`env var ${name} must be a non-negative number, got "${value}"`);
  return parsed;
}

/** LLM access config from env (provider-neutral; see AGENTS.md hard rules). */
export function llmConfigFromEnv(): LlmEnvConfig {
  const inputPerM = optionalPrice("PANELDX_LLM_INPUT_PRICE_PER_M");
  const outputPerM = optionalPrice("PANELDX_LLM_OUTPUT_PRICE_PER_M");
  return {
    apiKey: required("PANELDX_LLM_API_KEY"),
    baseURL: required("PANELDX_LLM_BASE_URL"),
    model: required("PANELDX_LLM_MODEL"),
    prices: inputPerM !== undefined && outputPerM !== undefined ? { inputPerM, outputPerM } : null,
  };
}
