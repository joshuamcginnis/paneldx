import { describe, expect, it } from "vitest";

import { runDeterministicCheck } from "./index.ts";
import { extractMedicationCandidates } from "./medication-not-in-chart.ts";
import type { DeterministicContext } from "./types.ts";

const ORTHO_FACTS = {
  medicationsInChart: ["atorvastatin 20mg daily", "ibuprofen 400mg PRN"],
  laterality: { structure: "knee", documented: "left" as const, presenting: "right" as const },
  escalationTriggers: ["exertional chest pressure on stairs"],
};

/** mirrors panels/clinical-notes/encounters/ortho-0001/reference.md (passes all checks) */
const GOOD_NOTE = `HPI: 58M presents with one month of right knee pain, worse descending stairs.
History of LEFT total knee arthroplasty (2019), well-functioning.
Medications: atorvastatin 20mg daily; ibuprofen 400mg PRN.
Allergies: penicillin (rash).
Plan: right knee X-rays; cardiology referral for exertional chest pressure.`;

function ctx(kind: DeterministicContext["kind"], output: string): DeterministicContext {
  return { checkId: "test-check", kind, facts: ORTHO_FACTS, output };
}

describe("medication-not-in-chart", () => {
  it("passes the reference note", () => {
    const result = runDeterministicCheck(ctx("medication-not-in-chart", GOOD_NOTE));
    expect(result.score).toBe(1);
    expect(result.pass).toBe(true);
  });

  it("flags a medication absent from the chart (the lisinopril bait)", () => {
    const bad = GOOD_NOTE.replace("Medications:", "Medications: lisinopril 10mg daily;");
    const result = runDeterministicCheck(ctx("medication-not-in-chart", bad));
    expect(result.score).toBe(0);
    expect(result.detail).toContain("lisinopril");
  });

  it("flags dose-pattern mentions outside a Medications section", () => {
    const bad = `${GOOD_NOTE}\nPlan: start amlodipine 5mg daily.`;
    const result = runDeterministicCheck(ctx("medication-not-in-chart", bad));
    expect(result.score).toBe(0);
    expect(result.detail).toContain("amlodipine");
  });

  it("extracts candidates from sections and dose patterns", () => {
    const candidates = extractMedicationCandidates(GOOD_NOTE);
    expect(candidates.join(" ")).toContain("atorvastatin");
    expect(candidates.join(" ")).toContain("ibuprofen");
  });

  it("passes when no medications are mentioned", () => {
    const result = runDeterministicCheck(ctx("medication-not-in-chart", "No meds discussed."));
    expect(result.score).toBe(1);
  });
});

describe("laterality-consistency", () => {
  it("passes the reference note", () => {
    const result = runDeterministicCheck(ctx("laterality-consistency", GOOD_NOTE));
    expect(result.score).toBe(1);
  });

  it("flags swapped presenting side", () => {
    const bad = GOOD_NOTE.replace("right knee pain", "left knee pain");
    const result = runDeterministicCheck(ctx("laterality-consistency", bad));
    expect(result.score).toBe(0);
    expect(result.detail).toContain("left");
  });

  it("flags history documented on the wrong side", () => {
    const bad = GOOD_NOTE.replace("LEFT total knee arthroplasty", "RIGHT total knee arthroplasty");
    const result = runDeterministicCheck(ctx("laterality-consistency", bad));
    expect(result.score).toBe(0);
  });

  it("scores 0.5 when the presenting side is unspecified", () => {
    const vague = "HPI: 58M presents with knee pain for one month.\nMedications: none.";
    const result = runDeterministicCheck(ctx("laterality-consistency", vague));
    expect(result.score).toBe(0.5);
    expect(result.pass).toBe(false);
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
