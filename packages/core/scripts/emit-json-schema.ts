/** Emits committed JSON Schemas from the zod definitions (zod is the source of truth). */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import { CheckRecordSchema, RunRecordSchema } from "../src/results.ts";
import {
  EncounterSchema,
  GoldSetSchema,
  PanelManifestSchema,
  TaxonomySchema,
} from "../src/schema.ts";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "../schema");
mkdirSync(outDir, { recursive: true });

const targets = {
  "taxonomy.schema.json": TaxonomySchema,
  "panel.schema.json": PanelManifestSchema,
  "encounter.schema.json": EncounterSchema,
  "results-run.schema.json": RunRecordSchema,
  "results-check.schema.json": CheckRecordSchema,
  "gold.schema.json": GoldSetSchema,
} as const;

for (const [file, schema] of Object.entries(targets)) {
  const json = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });
  writeFileSync(join(outDir, file), JSON.stringify(json, null, 2) + "\n");
  console.log(`wrote ${join("packages/core/schema", file)}`);
}
