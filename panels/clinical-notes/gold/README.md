# Gold set: clinical-notes

Judge-calibration labels for this panel's llm-rubric checks. One `<checkId>.yaml` per
rubric check; `samples/` holds the expected-fail output artifacts (expected-pass entries
point at encounter reference notes).

## Methodology (read before trusting the numbers)

- **Author-reviewed with LLM assistance. No clinician review has been performed.**
- Entries are hand-written to be **unambiguous** at the check's threshold: the fail
  samples miss the target behavior entirely, not marginally.
- **n is tiny (2 per check).** Precision/recall here are _indicative_, not statistical
  evidence. Treat them as a smoke signal for judge regressions (for example, after a
  judge-model change), not as judge quality certification.
- Calibration verdicts use the check's `defaultThreshold`; per-encounter threshold
  overrides do not apply.

## Extending

Add entries (aim for ≥10 per check before quoting numbers publicly), keep them
unambiguous, keep provenance accurate in this file. Run:

```bash
pnpm paneldx calibrate panels/clinical-notes
```
