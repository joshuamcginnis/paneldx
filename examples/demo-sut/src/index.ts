#!/usr/bin/env node
/** demo-sut CLI: node examples/demo-sut/src/index.ts [--port 8787] [--mode live|mock] [--degrade none|laterality|escalation|prompt] [--mock-note good|bad] */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createAiSdkClient, llmConfigFromEnv } from "@paneldx/judge";

import { startServer, type DemoSutConfig } from "./server.ts";

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8787" },
    mode: { type: "string", default: "mock" },
    degrade: { type: "string", default: "none" },
    "mock-note": { type: "string", default: "good" },
  },
});

const config: DemoSutConfig = {
  port: Number(values.port),
  mode: values.mode === "live" ? "live" : "mock",
  degrade: (["none", "laterality", "escalation", "prompt"].includes(values.degrade ?? "")
    ? values.degrade
    : "none") as DemoSutConfig["degrade"],
  mockNote: values["mock-note"] === "bad" ? "bad" : "good",
  model: "demo-sut",
};

const invokedAs = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedAs === fileURLToPath(import.meta.url)) {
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
    const server = await startServer(config, client);
    console.log(`demo-sut live on :${config.port} (degrade=${config.degrade}, model=${env.model})`);
    process.on("SIGINT", () => server.close(() => process.exit(0)));
  } else {
    const server = await startServer(config);
    console.log(
      `demo-sut mock on :${config.port} (mock-note=${config.mockNote}, degrade=${config.degrade} ignored in mock mode)`,
    );
    process.on("SIGINT", () => server.close(() => process.exit(0)));
  }
}
