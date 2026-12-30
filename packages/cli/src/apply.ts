import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { CliError } from "./index.ts";

const KNOWN_ENCOUNTER_FILES = new Set([
  "encounter.yaml",
  "transcript.md",
  "fhir.json",
  "reference.md",
]);

/**
 * Atomic, surgical apply of a modified panel draft:
 * 1. backup = rename dir aside (same filesystem; restored on any failure)
 * 2. dir = backup MINUS panel.yaml/prompts/encounters (gold/, README, and
 *    everything else preserved verbatim), PLUS the draft's versions; unknown
 *    files inside KEPT encounter dirs are also preserved
 * NOTE: a kill between rename and completion leaves <dir>.bak-<pid> —
 * recover with `mv <dir>.bak-<pid> <dir>`.
 */
export function applyModifiedPanel(
  dir: string,
  files: Map<string, string>,
  draftEncounterIds: string[],
): void {
  const backupDir = `${dir}.bak-${process.pid}`;
  if (existsSync(backupDir)) {
    throw new CliError(
      `stale backup ${backupDir} exists (interrupted earlier apply?) — inspect it, then restore with \`mv "${backupDir}" "${dir}"\` or delete it`,
      2,
    );
  }
  renameSync(dir, backupDir);
  try {
    mkdirSync(dir, { recursive: true });
    for (const dirent of readdirSync(backupDir, { recursive: true, withFileTypes: true })) {
      if (!dirent.isFile()) continue; // dirs are created on demand (EISDIR fix)
      // dirent.name is the BASENAME; rebuild the relative path from parentPath
      const full = join(dirent.parentPath, dirent.name);
      const rel = relative(backupDir, full).split(sep).join("/");
      if (rel === "panel.yaml" || rel.startsWith("prompts/") || rel.startsWith("encounters/"))
        continue;
      const to = join(dir, rel);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(full, to);
    }
    writeFileSync(join(dir, "panel.yaml"), files.get("panel.yaml")!);
    for (const [rel, content] of files) {
      if (rel === "panel.yaml") continue;
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    // preserve unknown files inside KEPT encounter dirs (draft round-trips
    // only the 4 known files per encounter)
    for (const encId of draftEncounterIds) {
      const backupEncDir = join(backupDir, "encounters", encId);
      if (!existsSync(backupEncDir)) continue;
      for (const dirent of readdirSync(backupEncDir, { recursive: true, withFileTypes: true })) {
        if (!dirent.isFile()) continue;
        const full = join(dirent.parentPath, dirent.name);
        const rel = relative(backupEncDir, full).split(sep).join("/");
        if (KNOWN_ENCOUNTER_FILES.has(rel)) continue;
        const to = join(dir, "encounters", encId, rel);
        mkdirSync(dirname(to), { recursive: true });
        cpSync(full, to);
      }
    }
  } catch (e) {
    // same footgun guard as generate --force
    if (dir === resolve(".") || dir === resolve("panels") || dir === (process.env.HOME ?? "")) {
      throw new CliError(`refusing to clean ${dir} during failed-apply recovery`, 2);
    }
    rmSync(dir, { recursive: true, force: true });
    try {
      renameSync(backupDir, dir);
    } catch (restoreError) {
      throw new CliError(
        `apply failed AND restore failed — your panel is intact at ${backupDir}; restore with \`mv "${backupDir}" "${dir}"\`: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`,
      );
    }
    throw new CliError(
      `apply failed — original panel restored: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  rmSync(backupDir, { recursive: true, force: true });
}
