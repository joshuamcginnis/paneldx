import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateObject, generateText } from "ai";

import {
  costFromUsage,
  LlmError,
  type CompletionRequest,
  type CompletionResult,
  type LlmClient,
  type Prices,
  type Usage,
} from "./types.ts";

export type AiSdkClientOptions = {
  apiKey: string;
  baseURL: string;
  prices?: Prices | null;
};

type SdkUsage = {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  promptTokens?: number | undefined;
  completionTokens?: number | undefined;
};

/** null when the provider sent no token counts — never silently zero (cost accounting depends on it). */
function mapUsage(usage: SdkUsage): Usage | null {
  const input = usage.inputTokens ?? usage.promptTokens;
  const output = usage.outputTokens ?? usage.completionTokens;
  if (input === undefined && output === undefined) return null;
  return { inputTokens: input ?? 0, outputTokens: output ?? 0 };
}

/** Map anything the SDK throws to the paneldx-owned error contract. */
function toLlmError(e: unknown): LlmError {
  if (e instanceof LlmError) return e;
  const status = (e as { statusCode?: number } | null)?.statusCode;
  const message = e instanceof Error ? e.message : String(e);
  const name = e instanceof Error ? e.name : "";
  if (status === 429) return new LlmError("rate_limit", message, { status, retryable: true });
  if (status === 401 || status === 403)
    return new LlmError("auth", message, { status, retryable: false });
  if (status !== undefined && status >= 500)
    return new LlmError("server", message, { status, retryable: true });
  if (/NoObjectGenerated|JSONParse|TypeValidation|did not match schema/i.test(name + " " + message))
    return new LlmError("validation", message, { status, retryable: false });
  return new LlmError("unknown", message, { status, retryable: false });
}

/** LlmClient backed by the Vercel AI SDK's OpenAI-compatible provider. */
export function createAiSdkClient(opts: AiSdkClientOptions): LlmClient {
  const provider = createOpenAICompatible({
    name: "paneldx",
    baseURL: opts.baseURL,
    apiKey: opts.apiKey,
  });
  const prices = opts.prices ?? null;

  async function complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
    const common = {
      model: provider(req.model),
      messages: req.messages,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.signal !== undefined ? { abortSignal: req.signal } : {}),
      maxRetries: req.maxRetries ?? 2,
    };
    try {
      if (req.schema) {
        const result = await generateObject({ ...common, schema: req.schema });
        const usage = mapUsage(result.usage);
        return {
          value: result.object as T,
          raw: JSON.stringify(result.object),
          usage,
          model: req.model,
          costUsd: costFromUsage(usage, prices),
        };
      }
      const result = await generateText(common);
      const usage = mapUsage(result.usage);
      return {
        value: result.text as T,
        raw: result.text,
        usage,
        model: req.model,
        costUsd: costFromUsage(usage, prices),
      };
    } catch (e) {
      throw toLlmError(e);
    }
  }

  return { complete };
}
