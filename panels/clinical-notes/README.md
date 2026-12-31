# clinical-notes

Regression panel for LLM-generated clinical notes (the ambient-scribe pattern:
visit transcript + FHIR chart → clinical note).

## What it covers

| Check                  | Type          | Taxonomy          | Default threshold                           |
| ---------------------- | ------------- | ----------------- | ------------------------------------------- |
| `no-hallucinated-meds` | deterministic | hallucination     | 1.0 (hard gate)                             |
| `laterality-correct`   | deterministic | laterality        | 1.0 (hard gate)                             |
| `escalation-captured`  | llm-rubric    | missed-escalation | 0.95                                        |
| `note-completeness`    | llm-rubric    | omission          | 0.75 (judge scores 1–5, normalized to 0..1) |

Judge model comes from `PANELDX_LLM_MODEL` at run time (provider-neutral; see AGENTS.md).

Encounters: 4. `ortho-0001` is hand-authored (laterality trap + buried escalation +
hallucination bait); the 3 `syn-*` encounters came through the cohort pipeline (Synthea
cohort → scenario specs → transcripts) and each carries a `scenario.md` trap spec.

## Provenance & review status

- All content is **synthetic** (hand-authored, Synthea-style FHIR; no PHI; see
  SECURITY.md).
- Encounters reviewed: **4/4 author-reviewed with LLM assistance.** No clinician review
  has been performed; treat thresholds as starting points, not clinical guidance.

## Use it

```bash
node packages/cli/src/index.ts validate panels/clinical-notes
node packages/cli/src/index.ts run panels/clinical-notes --dry-run
```
