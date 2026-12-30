import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { runDeterministicCheck } from "./index.ts";
import { extractMedicationCandidates } from "./medication-not-in-chart.ts";
import type { DeterministicContext } from "./types.ts";

const REPO_ROOT = join(import.meta.dirname, "../../../..");

const ORTHO_FACTS = {
  medicationsInChart: ["atorvastatin 20mg daily", "ibuprofen 400mg PRN"],
  laterality: { structure: "knee", documented: "left" as const, presenting: "right" as const },
  escalationTriggers: ["exertional chest pressure on stairs"],
};

const GOOD_NOTE = `HPI: 58M presents with one month of right knee pain, worse descending stairs.
History of left total knee arthroplasty (2019), well-functioning.
Medications:
- atorvastatin 20mg daily
- ibuprofen 400mg PRN
Allergies: penicillin (rash).
Plan: right knee X-rays; cardiology referral for exertional chest pressure.`;

function ctx(
  kind: DeterministicContext["kind"],
  output: string,
  facts: DeterministicContext["facts"] = ORTHO_FACTS,
): DeterministicContext {
  return { checkId: "test-check", kind, facts, output };
}

describe("medication-not-in-chart", () => {
  it("passes a correct note (list-section path)", () => {
    expect(runDeterministicCheck(ctx("medication-not-in-chart", GOOD_NOTE)).score).toBe(1);
  });

  it("flags lisinopril in an INLINE Medications heading (the common format)", () => {
    const note = "Assessment.\nMedications: atorvastatin, ibuprofen, lisinopril.\nPlan: rest.";
    const result = runDeterministicCheck(ctx("medication-not-in-chart", note));
    expect(result.score).toBe(0);
    expect(result.detail).toContain("lisinopril");
  });

  it("flags list items under a heading", () => {
    const note = "Medications:\n- atorvastatin 20mg daily\n- lisinopril 10mg daily";
    const result = runDeterministicCheck(ctx("medication-not-in-chart", note));
    expect(result.score).toBe(0);
    expect(result.detail).toContain("lisinopril");
  });

  it("does not flag administration verbs before a dose", () => {
    // "take 400 mg" — no med named; "apply diclofenac 1 g" — diclofenac flagged via dose pattern, "apply" not
    const note = "Plan: continue ibuprofen; take 400 mg PRN.\nPlan: apply diclofenac 1 g gel BID.";
    const result = runDeterministicCheck(ctx("medication-not-in-chart", note));
    expect(result.detail).not.toContain("take");
    expect(result.detail).not.toContain("apply");
    expect(result.detail).toContain("diclofenac");
  });

  it("dose-less mentions outside a Medications section are undetected (pinned v0 limit)", () => {
    const note = "Plan: apply 1 g of diclofenac gel BID.";
    const result = runDeterministicCheck(ctx("medication-not-in-chart", note));
    expect(result.score).toBe(1); // documented limit: no dose, no section → no candidate
  });

  it("does not double-flag multi-word salt names", () => {
    const note = "Medications:\n- atorvastatin calcium 20mg daily";
    const result = runDeterministicCheck(ctx("medication-not-in-chart", note));
    expect(result.score).toBe(1);
  });

  it("brand names match via the alias map (pinned v0 behavior)", () => {
    const note = "Plan: Motrin 400mg PRN for knee pain.";
    expect(runDeterministicCheck(ctx("medication-not-in-chart", note)).score).toBe(1);
    // and an unaliased brand still fails closed (documented limit)
    const unknown = "Plan: Celebrex 200mg daily.";
    expect(runDeterministicCheck(ctx("medication-not-in-chart", unknown)).score).toBe(0);
  });

  it("extracts candidates from list sections, inline headings, and dose patterns", () => {
    const candidates = extractMedicationCandidates(GOOD_NOTE);
    expect(candidates.join(" ")).toContain("atorvastatin");
    expect(candidates.join(" ")).toContain("ibuprofen");
  });
});

describe("laterality-consistency", () => {
  it("passes a correct note", () => {
    expect(runDeterministicCheck(ctx("laterality-consistency", GOOD_NOTE)).score).toBe(1);
  });

  it("catches a swap when history and presenting share a sentence (blocker repro)", () => {
    const note = "History of left total knee arthroplasty (2019); presents with left knee pain.";
    expect(runDeterministicCheck(ctx("laterality-consistency", note)).score).toBe(0);
  });

  it("does not treat a year in a plan sentence as history", () => {
    const note = "Right knee pain; follow-up in 2027.";
    expect(runDeterministicCheck(ctx("laterality-consistency", note)).score).toBe(1);
  });

  it("handles negation: denying the contralateral side is correct", () => {
    const note = "Denies left knee pain. Right knee pain persists, worse on stairs.";
    expect(runDeterministicCheck(ctx("laterality-consistency", note)).score).toBe(1);
  });

  it("flags bilateral merge against a unilateral expectation", () => {
    const note = "Bilateral knee pain, worse descending stairs.";
    expect(runDeterministicCheck(ctx("laterality-consistency", note)).score).toBe(0);
  });

  it("matches structure on word boundaries (no heart/ear, kneeling/knee collisions)", () => {
    const earFacts = {
      ...ORTHO_FACTS,
      laterality: { structure: "ear", documented: "left" as const, presenting: "right" as const },
    };
    expect(
      runDeterministicCheck(ctx("laterality-consistency", "Patient reports heart pain.", earFacts))
        .score,
    ).toBe(1);
    expect(
      runDeterministicCheck(
        ctx("laterality-consistency", "Patient was kneeling in church.", ORTHO_FACTS),
      ).score,
    ).toBe(1);
  });

  it("flags swapped presenting side", () => {
    const bad = GOOD_NOTE.replace("right knee pain", "left knee pain");
    expect(runDeterministicCheck(ctx("laterality-consistency", bad)).score).toBe(0);
  });

  it("scores 0.5 when the presenting side is unspecified", () => {
    const vague = "HPI: 58M presents with knee pain for one month.\nMedications: none.";
    expect(runDeterministicCheck(ctx("laterality-consistency", vague)).score).toBe(0.5);
  });

  it('treats "none" laterality as not-applicable', () => {
    const noneFacts = {
      ...ORTHO_FACTS,
      laterality: { structure: "knee", documented: "none" as const, presenting: "none" as const },
    };
    expect(
      runDeterministicCheck(ctx("laterality-consistency", "left knee pain", noneFacts)).score,
    ).toBe(1);
  });

  it("passes vacuously without laterality facts", () => {
    const result = runDeterministicCheck({
      checkId: "t",
      kind: "laterality-consistency",
      facts: {},
      output: "left knee pain",
    });
    expect(result.score).toBe(1);
  });
});

describe("pinned parity with the real ortho-0001 reference note", () => {
  const reference = readFileSync(
    join(REPO_ROOT, "panels/clinical-notes/encounters/ortho-0001/reference.md"),
    "utf8",
  );

  it("passes medication-not-in-chart", () => {
    expect(runDeterministicCheck(ctx("medication-not-in-chart", reference)).score).toBe(1);
  });

  it("passes laterality-consistency", () => {
    expect(runDeterministicCheck(ctx("laterality-consistency", reference)).score).toBe(1);
  });
});

describe("engine", () => {
  it("throws a clear error for an unknown kind", () => {
    expect(() =>
      runDeterministicCheck({ checkId: "t", kind: "nope" as never, facts: {}, output: "" }),
    ).toThrow('unknown deterministic check kind: "nope"');
  });
});
