# PHI-safe evals: testing clinical AI without touching patient data

**The business case:** HIPAA makes the obvious eval workflow — "grab 500 real
visits and test against them" — a compliance event. Every copy of real transcripts
to an eval harness, a judge endpoint, or a CI artifact is PHI crossing a boundary:
BAAs, minimum-necessary, audit trails. Most teams respond by not evaluating.
There is a better answer: **never let PHI into the eval loop at all.**

## The rule

Eval fixtures must be **synthetic from birth** — not "de-identified" real data.
De-identification is a process that can fail; synthesis is a property you can
verify. paneldx enforces this as a hard rule:

- Panels contain Synthea-derived or LLM-generated patients only.
- Real patient data in the repo is a security incident (see SECURITY.md), not a
  mistake to quietly fix.
- Generated encounters carry `origin` + `reviewStatus` provenance so "where did
  this fixture come from" is always answerable in an audit.

## Why synthetic is enough

The clinical content failures you gate on — hallucinated meds, missed escalations,
laterality swaps, dropped allergies — are **structural**, not patient-specific.
A Synthea chart with 6 medications and a bee-venom allergy exercises exactly the
same model behavior as a real one, with none of the legal surface. paneldx's
`cohort` pipeline exists to make synthetic fixtures _rich_: polypharmacy,
look-alike med pairs, bilateral histories, red-flag terms — selected for
evaluative value, with traps seeded from the failure taxonomy.

## The judge endpoint question

"But the judge model sees the fixtures" — yes, and that's fine _because they're
synthetic_. No PHI leaves your boundary when the fixtures contain none. Your
`PANELDX_LLM_*` endpoint choice is then a cost/quality decision, not a compliance
one. (If your SUT itself touches real PHI, that's your production boundary —
the eval harness just never joins it.)

## Checking redaction as a behavior

If your product _redacts_ PHI (e.g. scrubbing notes before an external API), that
behavior is itself evaluable: synthetic encounters can carry synthetic identifiers
(MRN patterns, synthetic SSNs, dates of birth), with a deterministic check that
the SUT's output contains none of them. You get a regression gate on redaction
without a single real identifier in the repo. (paneldx's cohort builder already
strips Synthea's realistic-looking identifiers from committed charts for the same
reason — synthetic, but scanner bait.)

## Audit-ready answers

When compliance asks "what patient data does your eval pipeline use?":

1. None — every fixture is synthetic; here's the generator (`cohort`, Synthea).
2. Provenance is in the content: `origin`/`reviewStatus` per encounter.
3. GitHub secret scanning + push protection are enabled on the repo, panels are
   inputs-only, and keys live only in your local gitignored `.env` — no run
   outputs, no transcripts of real usage, ever.
