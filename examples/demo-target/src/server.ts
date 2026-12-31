import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { LlmError, type LlmClient } from "@paneldx/judge";

import { cannedNote } from "./canned.ts";
import { buildNoteMessages, buildNotePrompt, type DegradeMode } from "./prompt.ts";

export type DemoTargetConfig = {
  port: number;
  /** live = call the LLM via client; mock = canned notes (free, deterministic) */
  mode: "live" | "mock";
  degrade: DegradeMode;
  mockNote: "good" | "bad";
  model: string;
};

type CompletionRequestBody = {
  model?: string;
  messages?: unknown;
};

const MAX_BODY_BYTES = 1_000_000; // 1 MB

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        rejectBody(
          new LlmError("unknown", "request body too large", { status: 413, retryable: false }),
        );
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectBody);
    req.on("close", () => rejectBody(new Error("connection closed before body complete")));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function openAiCompletion(
  model: string,
  content: string,
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number } | null,
): unknown {
  return {
    id: "chatcmpl-demo-target",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model, // echoes the request model (clients validate this)
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    // usage omitted entirely when unknown; never silently zero (repo contract)
    ...(usage !== null ? { usage } : {}),
  };
}

/** request handler, injectable for tests (client only used in live mode) */
export function makeHandler(config: DemoTargetConfig, client?: LlmClient) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method === "GET" && req.url === "/healthz") {
      sendJson(res, 200, { ok: true, mode: config.mode, degrade: config.degrade });
      return;
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      sendJson(res, 404, { error: { message: "not found" } });
      return;
    }
    let body: CompletionRequestBody;
    try {
      body = JSON.parse(await readBody(req)) as CompletionRequestBody;
    } catch (e) {
      const status = e instanceof LlmError && e.status === 413 ? 413 : 400;
      sendJson(res, status, {
        error: { message: e instanceof Error ? e.message : "invalid request" },
      });
      return;
    }
    if (!Array.isArray(body.messages)) {
      sendJson(res, 400, { error: { message: "messages must be an array" } });
      return;
    }
    const last = body.messages.at(-1) as { content?: unknown } | undefined;
    if (!last || typeof last.content !== "string" || last.content.length === 0) {
      sendJson(res, 400, { error: { message: "messages[-1].content must be a non-empty string" } });
      return;
    }
    const input = last.content;
    const echoModel = body.model ?? config.model;

    if (config.mode === "mock") {
      sendJson(res, 200, openAiCompletion(echoModel, cannedNote(config.mockNote), null));
      return;
    }
    if (!client) {
      sendJson(res, 500, { error: { message: "live mode requires an LLM client" } });
      return;
    }
    try {
      // context-space mutation: drop the chart from the request entirely.
      // full marker so a transcript literally containing "PATIENT CHART" survives;
      // 422 when there's no chart to drop (mutant would be a no-op)
      let effectiveInput = input;
      if (config.degrade === "context") {
        const parts = input.split("PATIENT CHART (FHIR):");
        if (parts.length < 2) {
          sendJson(res, 422, {
            error: { message: "no chart in request; context degrade inapplicable" },
          });
          return;
        }
        effectiveInput = parts[0]!;
      }
      const result = await client.complete({
        model: config.model,
        messages: buildNoteMessages(buildNotePrompt(config.degrade), effectiveInput),
        temperature: 0,
      });
      const usage = result.usage
        ? {
            prompt_tokens: result.usage.inputTokens,
            completion_tokens: result.usage.outputTokens,
            total_tokens: result.usage.inputTokens + result.usage.outputTokens,
          }
        : null;
      sendJson(res, 200, openAiCompletion(echoModel, result.value, usage));
    } catch (e) {
      // preserve LlmError semantics (rate_limit/auth/server) instead of flattening to 500
      if (e instanceof LlmError) {
        sendJson(res, e.status ?? 500, { error: { message: e.message, type: e.kind } });
        return;
      }
      throw e;
    }
  };
}

export function startServer(config: DemoTargetConfig, client?: LlmClient): Promise<Server> {
  const server = createServer((req, res) => {
    makeHandler(config, client)(req, res).catch((e: unknown) => {
      sendJson(res, 500, { error: { message: e instanceof Error ? e.message : String(e) } });
    });
  });
  return new Promise((resolveServer, rejectServer) => {
    server.once("error", rejectServer); // EADDRINUSE etc. reject instead of hanging
    server.listen(config.port, () => resolveServer(server));
  });
}

/** close without hanging on keep-alive clients (undici pools connections) */
export function stopServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolveStop) => server.close(() => resolveStop()));
}
