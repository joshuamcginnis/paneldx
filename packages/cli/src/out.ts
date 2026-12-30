/**
 * Zero-dep CLI output helpers: TTY/NO_COLOR-aware ANSI, symbols, aligned columns.
 * Presentation lives here so commands stay readable and tests can assert on
 * plain text (NO_COLOR=1 or a piped stdout strips all codes).
 */

const enabled =
  Boolean(process.stdout.isTTY) && !process.env.NO_COLOR && process.env.TERM !== "dumb";

const wrap =
  (code: string) =>
  (s: string): string =>
    enabled ? `\u001b[${code}m${s}\u001b[0m` : s;

export const bold = wrap("1");
export const dim = wrap("2");
export const red = wrap("31");
export const green = wrap("32");
export const yellow = wrap("33");
export const cyan = wrap("36");

export const sym = {
  pass: enabled ? "✓" : "PASS",
  fail: enabled ? "✗" : "FAIL",
  warn: enabled ? "⚠" : "WARN",
  arrow: "→",
  dot: "·",
} as const;

export const passMark = (ok: boolean): string => (ok ? green(sym.pass) : red(sym.fail));

/** string length without ANSI escape sequences (for alignment) */
// oxlint-disable-next-line no-control-regex -- intentional: matches ANSI ESC sequences
const visibleLength = (s: string): number => s.replace(/\u001b\[[0-9;]*m/g, "").length;

/** fixed-width cell (pad end), measured on the uncolored string */
export const cell = (s: string, width: number): string => {
  const len = visibleLength(s);
  return len >= width ? s : s + " ".repeat(width - len);
};

/** align rows of string columns to the widest cell per column (ANSI-aware) */
export function columns(rows: string[][], gap = 2): string[] {
  if (rows.length === 0) return [];
  const cols = Math.max(...rows.map((r) => r.length));
  const widths = Array.from({ length: cols }, (_, c) =>
    Math.max(...rows.map((r) => visibleLength(r[c] ?? ""))),
  );
  return rows.map((r) =>
    r
      .map((val, c) => (c === r.length - 1 ? val : cell(val, widths[c]!)))
      .join(" ".repeat(gap))
      .trimEnd(),
  );
}

export function section(title: string): void {
  console.log(`\n${bold(title)}`);
}

/** key/value line with a dim key */
export function kv(key: string, value: string): string {
  return `${dim(key)} ${value}`;
}
