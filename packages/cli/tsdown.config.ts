import { defineConfig } from "tsdown";

/**
 * Single-file CLI bundle: workspace packages (@paneldx/*) and runtime deps
 * (commander, yaml, zod, ai SDK) are inlined; node builtins stay external.
 * The repo dev flow runs src/index.ts directly (native TS) — dist is the
 * publish artifact only.
 */
export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node22",
  outDir: "dist",
  // source already carries the bin shebang; tsdown preserves it
  // single-entry bundle (code-split chunks): workspace packages + runtime deps inlined;
  // node builtins external. zod needs the subpath regex — the ai SDK imports zod/v3 + zod/v4
  external: [/^node:/],
  noExternal: [
    /^@paneldx\//,
    "commander",
    "yaml",
    /^zod(\/.*)?$/,
    "ai",
    "@ai-sdk/openai-compatible",
  ],
  sourcemap: false,
  minify: false,
});
