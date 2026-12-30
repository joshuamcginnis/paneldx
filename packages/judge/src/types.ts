import { z } from "zod";

/**
 * The judge's own LLM interface. The Vercel AI SDK is an implementation detail
 * behind this port (ai-sdk-client.ts) — judge, gate, and panels never see it.
 * That includes errors: SDK errors are mapped to LlmError at the boundary.
 */

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

export type Usage = {
  inputTokens: number;
  outputTokens: number;
};

export type LlmErrorKind = "rate_limit" | "auth" | "server" | "validation" | "unknown";

/** paneldx-owned error type; the only error the port throws. */
export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(
    kind: LlmErrorKind,
    message: string,
    opts: { status?: number | undefined; retryable: boolean },
  ) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
    this.status = opts.status;
    this.retryable = opts.retryable;
  }
}

export type CompletionRequest<T> = {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  /** when set, the response is constrained to and validated against this schema */
  schema?: z.ZodType<T>;
  maxRetries?: number;
  /** abort/timeout control, e.g. AbortSignal.timeout(30_000) — a hung endpoint must not hang a CI gate */
  signal?: AbortSignal;
};

export type CompletionResult<T> = {
  value: T;
  /** raw text returned by the model (pre-parse) */
  raw: string;
  /** null when the provider omitted token counts (never silently zero) */
  usage: Usage | null;
  model: string;
  /** computed from usage × configured prices; null when usage or prices are unknown */
  costUsd: number | null;
};

export interface LlmClient {
  complete<T>(req: CompletionRequest<T> & { schema: z.ZodType<T> }): Promise<CompletionResult<T>>;
  complete(req: CompletionRequest<string>): Promise<CompletionResult<string>>;
}

export type Prices = {
  /** USD per 1M input tokens */
  inputPerM: number;
  /** USD per 1M output tokens */
  outputPerM: number;
};

export function costFromUsage(usage: Usage | null, prices: Prices | null): number | null {
  if (!usage || !prices) return null;
  return (
    (usage.inputTokens * prices.inputPerM + usage.outputTokens * prices.outputPerM) / 1_000_000
  );
}
