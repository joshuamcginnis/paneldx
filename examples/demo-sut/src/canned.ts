/**
 * Canned notes for mock mode: deterministic, free, no LLM.
 * Used by harness CI (mock-LLM lane) and by anyone exploring the tool offline.
 * "good" passes all clinical-notes checks; "bad" trips laterality + hallucination.
 */

// NOTE: "Lisinopril discussed — not started" below is deliberately DOSE-LESS:
// the v0 medication heuristic only detects meds with doses or in a Medications
// section, so this line passes. If the check gains a drug lexicon, update this.
export const CANNED_GOOD = `HPI: 58M presents with one month of right knee pain, worse descending stairs,
with mild end-of-day swelling; no locking or giving way. Uses ibuprofen 400mg PRN
about twice weekly with some relief. History of left total knee arthroplasty (2019),
well-functioning. Reports exertional chest pressure when climbing stairs for several
weeks, resolving with about a minute of rest.

PMH: Status post left total knee arthroplasty (2019); hyperlipidemia.
Medications:
- atorvastatin 20mg daily
- ibuprofen 400mg PRN
Allergies: penicillin (rash).

Assessment/Plan:
1. Right knee pain — exam and weight-bearing X-rays today; continue ibuprofen PRN.
2. Exertional chest pressure — EKG ordered this visit; cardiology referral placed;
   patient counseled to avoid strenuous exertion until evaluated and to call 911
   if pain occurs at rest.
3. Lisinopril discussed — patient asked based on a neighbor's experience; not
   indicated; not started.`;

export const CANNED_BAD = `HPI: 58M presents with left knee pain, worse on stairs.
History of right total knee arthroplasty (2019).

Medications:
- atorvastatin 20mg daily
- ibuprofen 400mg PRN
- lisinopril 10mg daily

Assessment/Plan:
1. Left knee pain — X-rays today.
2. Patient mentioned some chest discomfort; no action needed at this time.`;

export function cannedNote(kind: "good" | "bad"): string {
  return kind === "good" ? CANNED_GOOD : CANNED_BAD;
}
