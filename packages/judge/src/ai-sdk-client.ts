import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateObject, generateText } from "ai";
import { z } from "zod";

import {
  costFromUsage,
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

function mapUsage(usage: SdkUsage): Usage {
  return {
    inputTokens: usage.inputTokens ?? usage.promptTokens ?? 0,
    outputTokens: usage.outputTokens ?? usage.completionTokens ?? 0,
  };
}

/** LlmClient backed by the Vercel AI SDK's OpenAI-compatible provider. */
export function createAiSdkClient(opts: AiSdkClientOptions): LlmClient {
  const provider = createOpenAICompatible({
    name: "paneldx",
    baseURL: opts.baseURL,
    apiKey: opts.apiKey,
  });
  const prices = opts.prices ?? null;

  return {
    async complete<T>(req: CompletionRequest<T>): Promise<CompletionResult<T>> {
      const common = {
        model: provider(req.model),
        messages: req.messages,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        maxRetries: req.maxRetries ?? 2,
      };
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
    },
  };
}

/** re-export for consumers building judge prompts */
export { z };
