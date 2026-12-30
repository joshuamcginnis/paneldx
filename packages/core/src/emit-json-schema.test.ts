import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import { EncounterSchema, PanelManifestSchema, TaxonomySchema } from "./schema.ts";

/** Drift guard: committed JSON Schemas must match the zod source of truth. */
const SCHEMA_DIR = join(import.meta.dirname, "../schema");

const targets = {
  "taxonomy.schema.json": TaxonomySchema,
  "panel.schema.json": PanelManifestSchema,
  "encounter.schema.json": EncounterSchema,
} as const;

describe("emitted JSON Schemas", () => {
  for (const [file, schema] of Object.entries(targets)) {
    it(`${file} is up to date (run: pnpm emit:schema)`, () => {
      const committed = JSON.parse(readFileSync(join(SCHEMA_DIR, file), "utf8"));
      const emitted = z.toJSONSchema(schema, { target: "draft-2020-12", io: "input" });
      expect(emitted).toEqual(committed);
    });
  }
});
