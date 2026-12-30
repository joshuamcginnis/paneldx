/** Structured validation diagnostics: human-readable by default, --json for machines. */

export type Diagnostic = {
  severity: "error" | "warning";
  /** file the diagnostic belongs to (absolute or as given) */
  file: string;
  /** stable machine-readable code, e.g. "unknown-check" */
  code: string;
  message: string;
};

export function err(d: Omit<Diagnostic, "severity">): Diagnostic {
  return { severity: "error", ...d };
}

export function warn(d: Omit<Diagnostic, "severity">): Diagnostic {
  return { severity: "warning", ...d };
}

export function hasErrors(diagnostics: Diagnostic[]): boolean {
  return diagnostics.some((d) => d.severity === "error");
}

export function formatDiagnostics(diagnostics: Diagnostic[]): string {
  if (diagnostics.length === 0) return "no issues";
  return diagnostics
    .map((d) => `${d.severity.padEnd(7)} ${d.code.padEnd(22)} ${d.file}\n         ${d.message}`)
    .join("\n");
}
