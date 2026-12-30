import { z } from "zod";

/**
 * The judge's own LLM interface. The Vercel AI SDK is an implementation detail
 * behind this port (ai-sdk-client.ts) — judge, gate, and panels never see it.
 */

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type Usage = {
  inputTokens: number;
  outputTokens: number;
};

export type CompletionRequest<T> = {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  /** when set, the response is constrained to and validated against this schema */
  schema?: z.ZodType<T>;
  maxRetries?: number;
};

export type CompletionResult<T> = {
  value: T;
  /** raw text returned by the model (pre-parse) */
  raw: string;
  usage: Usage;
  model: string;
  /** computed from usage × configured prices; null when no prices configured */
  costUsd: number | null;
};

export interface LlmClient {
  complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>>;
}

export type Prices = {
  /** USD per 1M input tokens */
  inputPerM: number;
  /** USD per 1M output tokens */
  outputPerM: number;
};

export function costFromUsage(usage: Usage, prices: Prices | null): number | null {
  if (!prices) return null;
  return (
    (usage.inputTokens * prices.inputPerM + usage.outputTokens * prices.outputPerM) / 1_000_000
  );
}
