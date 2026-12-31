#!/usr/bin/env node
/** demo-target CLI: node examples/demo-target/src/index.ts [--port 8787] [--mode live|mock] [--degrade none|laterality|escalation|medication|prompt|context] [--mock-note good|bad] */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createAiSdkClient, llmConfigFromEnv } from "@paneldx/judge";

import { startServer, stopServer, type DemoTargetConfig } from "./server.ts";

const USAGE = `demo-target: reference system-under-test

Options:
  --port <n>                          listen port (default 8787)
  --mode <mock|live>                  mock = canned notes (free); live = real LLM via PANELDX_LLM_* env
  --degrade <none|laterality|escalation|medication|prompt|context>
                                      drop one safety instruction (prompt-space) or
                                      drop the chart (context-space); mutation testing
  --mock-note <good|bad>              canned note to serve in mock mode
`;

function fail(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(1);
}

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8787" },
    mode: { type: "string", default: "mock" },
    degrade: { type: "string", default: "none" },
    "mock-note": { type: "string", default: "good" },
  },
});

// no silent fallbacks: a typo'd knob must fail loudly (mutation testing depends on it)
const port = Number(values.port);
if (!Number.isInteger(port) || port <= 0 || port > 65535) fail(`invalid --port: "${values.port}"`);
if (values.mode !== "mock" && values.mode !== "live") fail(`invalid --mode: "${values.mode}"`);
const DEGRADES = ["none", "laterality", "escalation", "medication", "prompt", "context"] as const;
if (!DEGRADES.includes(values.degrade as (typeof DEGRADES)[number]))
  fail(`invalid --degrade: "${values.degrade}"`);
if (values["mock-note"] !== "good" && values["mock-note"] !== "bad")
  fail(`invalid --mock-note: "${values["mock-note"]}"`);

const config: DemoTargetConfig = {
  port,
  mode: values.mode,
  degrade: values.degrade as DemoTargetConfig["degrade"],
  mockNote: values["mock-note"],
  model: "demo-target",
};

const invokedAs = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedAs === fileURLToPath(import.meta.url)) {
  let server;
  if (config.mode === "live") {
    try {
      process.loadEnvFile();
    } catch {
      // .env optional
    }
    const env = llmConfigFromEnv();
    config.model = env.model;
    const client = createAiSdkClient({
      apiKey: env.apiKey,
      baseURL: env.baseURL,
      prices: env.prices,
    });
    server = await startServer(config, client);
    console.log(
      `demo-target live on :${config.port} (degrade=${config.degrade}, model=${env.model})`,
    );
  } else {
    server = await startServer(config);
    console.log(
      `demo-target mock on :${config.port} (mock-note=${config.mockNote}, degrade=${config.degrade} ignored in mock mode)`,
    );
  }
  process.on("SIGINT", () => void stopServer(server).then(() => process.exit(0)));
}
