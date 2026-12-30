import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import type { LlmClient } from "@paneldx/judge";

import { cannedNote } from "./canned.ts";
import { buildNoteMessages, buildNotePrompt, type DegradeMode } from "./prompt.ts";

export type DemoSutConfig = {
  port: number;
  /** live = call the LLM via client; mock = canned notes (free, deterministic) */
  mode: "live" | "mock";
  degrade: DegradeMode;
  mockNote: "good" | "bad";
  model: string;
};

type CompletionRequestBody = {
  model?: string;
  messages?: { role: string; content: string }[];
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", rejectBody);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function openAiCompletion(model: string, content: string): unknown {
  return {
    id: "chatcmpl-demo-sut",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  };
}

/** request handler, injectable for tests (client only used in live mode) */
export function makeHandler(config: DemoSutConfig, client?: LlmClient) {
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
    } catch {
      sendJson(res, 400, { error: { message: "invalid JSON body" } });
      return;
    }
    const input = body.messages?.at(-1)?.content;
    if (!input) {
      sendJson(res, 400, { error: { message: "messages required" } });
      return;
    }

    let note: string;
    if (config.mode === "mock") {
      note = cannedNote(config.mockNote);
    } else {
      if (!client) {
        sendJson(res, 500, { error: { message: "live mode requires an LLM client" } });
        return;
      }
      const result = await client.complete({
        model: config.model,
        messages: buildNoteMessages(buildNotePrompt(config.degrade), input),
        temperature: 0,
      });
      note = result.value;
    }
    sendJson(res, 200, openAiCompletion(config.model, note));
  };
}

export function startServer(config: DemoSutConfig, client?: LlmClient): Promise<Server> {
  const server = createServer((req, res) => {
    makeHandler(config, client)(req, res).catch((e: unknown) => {
      sendJson(res, 500, { error: { message: e instanceof Error ? e.message : String(e) } });
    });
  });
  return new Promise((resolveServer) => {
    server.listen(config.port, () => resolveServer(server));
  });
}
