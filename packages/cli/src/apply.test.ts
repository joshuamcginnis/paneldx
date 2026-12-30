import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { applyModifiedPanel } from "./apply.ts";
import { CliError } from "./index.ts";

/** clinical-notes-shaped fixture: panel.yaml, prompts/, encounters/ (with gold/ + README) */
function makePanel(dir: string): void {
  mkdirSync(join(dir, "prompts"), { recursive: true });
  mkdirSync(join(dir, "encounters", "enc-0001"), { recursive: true });
  mkdirSync(join(dir, "gold", "samples"), { recursive: true });
  writeFileSync(join(dir, "panel.yaml"), "id: test-panel\nversion: 0.1.0\n");
  writeFileSync(join(dir, "prompts", "rubric.md"), "old prompt");
  writeFileSync(join(dir, "encounters", "enc-0001", "encounter.yaml"), "id: enc-0001\n");
  writeFileSync(join(dir, "encounters", "enc-0001", "transcript.md"), "dialogue");
  writeFileSync(join(dir, "encounters", "enc-0001", "scenario.md"), "custom encounter file");
  writeFileSync(join(dir, "gold", "samples", "s.md"), "gold sample");
  writeFileSync(join(dir, "gold", "note.yaml"), "checkId: rubric\n");
  writeFileSync(join(dir, "README.md"), "# panel readme\n");
}

function draftFiles(overrides: Record<string, string> = {}): Map<string, string> {
  return new Map<string, string>([
    ["panel.yaml", "id: test-panel\nversion: 0.1.0\n# modified\n"],
    ["prompts/rubric.md", "new prompt"],
    ["encounters/enc-0001/encounter.yaml", "id: enc-0001\n# modified\n"],
    ["encounters/enc-0001/transcript.md", "dialogue v2"],
    ...Object.entries(overrides),
  ]);
}

describe("applyModifiedPanel", () => {
  it("applies draft files while preserving gold/, README, and unknown encounter files", () => {
    const dir = mkdtempSync(join(tmpdir(), "paneldx-apply-"));
    makePanel(dir);
    applyModifiedPanel(dir, draftFiles(), ["enc-0001"]);

    // draft versions landed
    expect(readFileSync(join(dir, "panel.yaml"), "utf8")).toContain("# modified");
    expect(readFileSync(join(dir, "prompts", "rubric.md"), "utf8")).toBe("new prompt");
    expect(readFileSync(join(dir, "encounters", "enc-0001", "transcript.md"), "utf8")).toBe(
      "dialogue v2",
    );
    // preserved verbatim
    expect(readFileSync(join(dir, "gold", "samples", "s.md"), "utf8")).toBe("gold sample");
    expect(readFileSync(join(dir, "gold", "note.yaml"), "utf8")).toBe("checkId: rubric\n");
    expect(readFileSync(join(dir, "README.md"), "utf8")).toBe("# panel readme\n");
    expect(readFileSync(join(dir, "encounters", "enc-0001", "scenario.md"), "utf8")).toBe(
      "custom encounter file",
    );
    // no backup left behind
    expect(existsSync(`${dir}.bak-${process.pid}`)).toBe(false);
  });

  it("deletes prompts/encounters the draft removed", () => {
    const dir = mkdtempSync(join(tmpdir(), "paneldx-apply-"));
    makePanel(dir);
    mkdirSync(join(dir, "prompts"), { recursive: true });
    writeFileSync(join(dir, "prompts", "stale.md"), "stale");
    mkdirSync(join(dir, "encounters", "enc-0002"), { recursive: true });
    writeFileSync(join(dir, "encounters", "enc-0002", "transcript.md"), "gone");

    applyModifiedPanel(dir, draftFiles(), ["enc-0001"]); // draft has only enc-0001

    expect(existsSync(join(dir, "prompts", "stale.md"))).toBe(false);
    expect(existsSync(join(dir, "encounters", "enc-0002"))).toBe(false);
    expect(existsSync(join(dir, "encounters", "enc-0001"))).toBe(true);
  });

  it("restores the original intact when the apply fails mid-write", () => {
    const dir = mkdtempSync(join(tmpdir(), "paneldx-apply-"));
    makePanel(dir);
    // poison: "prompts" exists as a FILE in backup — draft's prompts/x.md mkdir fails
    const files = new Map([
      ["panel.yaml", "id: test-panel\n"],
      ["prompts-sub/x.md", "ok"],
      ["prompts/broken.md", "fails because backup has a FILE named prompts"],
    ]);
    // make backup's "prompts" a file, not a dir (makePanel created it as a dir)
    const promptsDir = join(dir, "prompts");
    rmSync(promptsDir, { recursive: true });
    writeFileSync(promptsDir, "i am a file named prompts");

    expect(() => applyModifiedPanel(dir, files, ["enc-0001"])).toThrow(CliError);
    // original restored intact
    expect(readFileSync(join(dir, "panel.yaml"), "utf8")).toContain("version: 0.1.0");
    expect(readFileSync(join(dir, "gold", "samples", "s.md"), "utf8")).toBe("gold sample");
    expect(existsSync(`${dir}.bak-${process.pid}`)).toBe(false);
  });

  it("rejects when a stale backup exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "paneldx-apply-"));
    makePanel(dir);
    mkdirSync(`${dir}.bak-${process.pid}`);
    expect(() => applyModifiedPanel(dir, draftFiles(), [])).toThrow("stale backup");
  });
});
