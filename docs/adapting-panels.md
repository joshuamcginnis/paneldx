# Adapting panels

Panels are content: directories of YAML + markdown + JSON that diff and review like code.
There is no plugin API and (pre-1.0) no formal `extends` mechanism — adaptation is copy,
edit, generate, or modify. This guide covers the four paths and when to use each.

## Path 1 — Copy and edit by hand (full control)

```bash
cp -r panels/clinical-notes panels/your-panel-id
```

1. Edit `panel.yaml`: new `id`, `name`, `description`, `task`; keep `schemaVersion: 0.1.0`.
2. Prune the `checks` library to what your task needs; write new judge prompts in `prompts/`.
3. Replace `encounters/` with your own (see "Encounters" below).
4. `pnpm paneldx validate panels/your-panel-id` — it catches unknown checks, missing files,
   missing `facts`, and bad thresholds before you spend a cent.

Hand-authoring is the right path for your flagship panel: you choose the traps, you control
the prose, and `origin: hand-authored` + `reviewStatus: author-reviewed` in each
`encounter.yaml` records that provenance.

## Path 2 — `paneldx generate` (cold start)

```bash
pnpm paneldx generate "discharge-summary quality: hallucinated follow-ups, \
  missed pending labs, medication reconciliation omissions"
```

You get a validated draft panel — checks, judge prompts, synthetic encounters — staged with
a summary preview. Nothing lands without `--yes`. Treat the output as a *draft*: the
encounters arrive `origin: generated` / `reviewStatus: unreviewed`, and the workflow
expectation is that you review them before they carry weight. (See
`panels/chartqa-grounding-med-fidelity/` for real generate output.)

## Path 3 — `paneldx modify` (surgical edits)

```bash
pnpm paneldx modify panels/your-panel-id "tighten the escalation threshold to 0.99 \
  and add a Spanish-language encounter"
```

Same guardrails as generate: staging, full validation, preview diff, `--yes` to apply.
Two preservation rules matter:

- **Existing check prompts are never rewritten** — judge prompts are calibrated artifacts;
  the draft's prompt text only lands for *new* checks.
- **Existing encounters keep their `origin`/`reviewStatus`** — only genuinely new encounters
  are tagged generated/unreviewed.

`gold/`, READMEs, and unknown files inside kept encounter dirs survive a modify verbatim.

## Path 4 — `paneldx cohort` (synthetic patients at scale)

For encounter volume with realistic chart structure, the Synthea pipeline:

```bash
pnpm paneldx cohort generate --count 50            # Docker; SHA-256-pinned jar, digest-pinned image
pnpm paneldx cohort build --in .paneldx/cohort --panel panels/clinical-notes --top 3
```

`build` scores patients for evaluative value (polypharmacy, look-alike med pairs, bilateral
history, red-flag terms), seeds taxonomy-mapped traps, generates chart-safe transcripts
(no invented conditions/allergies), and writes encounters `origin: generated`,
`reviewStatus: unreviewed`, each with a `scenario.md` trap spec. Review them like any
generated content; flip `reviewStatus` as you go.

## Encounters: the parts that matter

Each encounter is `encounter.yaml` + input files:

- **`facts`** are the ground truth deterministic checks verify against — no judge involved.
  `medicationsInChart` and `laterality` map to the two deterministic kinds; *all* facts
  (including `escalationTriggers`) are also substituted into rubric prompts. Missing facts
  for an applied deterministic check is a validation error, not a runtime surprise.
- **`labels`** are free-form `key: value` tags. They're how `gate` slices regressions
  (`specialty=orthopedics: 4/4 regressed`), so label for the cuts you'll want at gate time:
  specialty, language, input_length, trap type.
- **Per-encounter threshold overrides** (`checks: [{id, threshold}]`) are for hard gates on
  specific encounters — e.g. a seeded-trap encounter where anything below 1.0 is a failure.

## Taxonomy: extending the failure vocabulary

Checks reference taxonomy entry ids from the repo-root `taxonomy.yaml`. Adding an entry is a
content change: give it an `id`, a `name`, a one-line `definition`, and an `example`. Keep
entries *falsifiable* — "note contains a medication absent from the chart" is checkable;
"note is low quality" is not. Nine entries cover the common clinical-LLM failure modes; add
sparingly.

## Conventions that keep panels trustworthy

- **Panels are inputs + expectations only.** Never commit run outputs, baselines, or results
  into `panels/` (`.paneldx/` is gitignored for a reason).
- **Synthetic data only.** Synthea-derived or LLM-generated; no PHI, ever. If real patient
  data appears, it's a security incident (SECURITY.md).
- **Review status is load-bearing.** `unreviewed` generated content is fine in a branch;
  a versioned panel release should be all `author-reviewed`.
- **Judge model comes from env**, never panel content — `defaults.judgeModel` is a name
  hint only; endpoints and keys are always `PANELDX_LLM_*`.
