import { describe, expect, it } from "vitest";

import { bold, cell, columns, green, passMark, red, sym } from "./out.ts";

// tests run piped (no TTY) → color disabled; assertions are on plain text
describe("out", () => {
  it("strips color when not a TTY / NO_COLOR", () => {
    expect(bold("hello")).toBe("hello");
    expect(red("x")).toBe("x");
    expect(green("y")).toBe("y");
  });

  it("symbols fall back to ASCII when color is disabled", () => {
    expect(sym.pass).toBe("PASS");
    expect(sym.fail).toBe("FAIL");
    expect(passMark(true)).toBe("PASS");
    expect(passMark(false)).toBe("FAIL");
  });

  it("cell pads to width", () => {
    expect(cell("ab", 5)).toBe("ab   ");
    expect(cell("abcde", 3)).toBe("abcde");
  });

  it("columns aligns to the widest cell per column", () => {
    const out = columns([
      ["a", "longer"],
      ["wide", "b"],
    ]);
    expect(out[0]).toBe("a     longer");
    expect(out[1]).toBe("wide  b");
  });

  it("columns handles ragged rows and empty input", () => {
    expect(columns([])).toEqual([]);
    expect(columns([["only"]])).toEqual(["only"]);
  });
});
