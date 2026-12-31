![paneldx — Run the panel before you ship](assets/brand/banner.svg)

# paneldx

[![ci](https://github.com/joshuamcginnis/paneldx/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/joshuamcginnis/paneldx/actions/workflows/ci.yml)
[![license: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![node >=22.18](https://img.shields.io/badge/node-%3E%3D22.18-339933)](https://nodejs.org)
[![pnpm 12](https://img.shields.io/badge/pnpm-12-F69220)](https://pnpm.io)

**Versioned clinical eval panels + a thin harness.** Synthetic, PHI-free patient encounters;
clinician-style rubrics; a named failure taxonomy — plugged into the eval runner and
observability stack you already have, with a pass/fail gate on every PR.

![Demo: a degraded SUT output fails the gate with a slice-level diff and measured cost](assets/demo/paneldx-demo.gif)

## Why

Clinical LLM features regress silently: a prompt tweak, a model swap, a context-window change —
and the note that used to capture the allergy no longer does. Unit tests don't cover clinical
judgment; generic eval frameworks don't carry clinical fixtures. paneldx is the middle layer:

- **Panels are content, not code** — versioned synthetic encounters (FHIR chart + transcript +
  facts) with expectations, so a regression suite diffs and reviews like any other artifact.
- **Two check types** — deterministic rules (med-not-in-chart, laterality) that need no judge,
  and LLM rubrics scored against per-encounter ground truth, with thresholds calibrated against
  a gold set.
- **Bring your own everything** — judge model via OpenAI-compatible env config, runner via
  emitters (promptfoo today), CI via one `gate` command. paneldx never locks you to a vendor.

## Quickstart

Prerequisites: Node 22.18+ and pnpm 12.

```bash
git clone git@github.com:joshuamcginnis/paneldx.git && cd paneldx
pnpm install

pnpm validate:panels                              # schema + cross-reference checks
pnpm paneldx run panels/clinical-notes --dry-run  # execution plan, no LLM calls
```

A live run needs a judge endpoint (any OpenAI-compatible API) and a system under test —
`examples/demo-sut` is a reference one (mock mode serves a canned note, free; `--mode live`
drafts notes via your `PANELDX_LLM_*` endpoint):

```bash
cp .env.example .env   # PANELDX_LLM_API_KEY / BASE_URL / MODEL — any provider you choose

node examples/demo-sut/src/index.ts &        # http://127.0.0.1:8787 (kill %1 when done)
pnpm paneldx run panels/clinical-notes       # --sut defaults to the demo address (noted)

# bless the first run as the baseline, then gate any later run against it
cp .paneldx/results.jsonl .paneldx/baseline.jsonl
pnpm paneldx gate                            # flags default to the .paneldx layout
```

Gate output looks like (a degraded SUT — `--degrade medication` — real output trimmed):

```
REGRESSIONS (pass → fail):
  ✗ ortho-0001/no-hallucinated-meds [specialty=orthopedics, …]  1.00→0.00  medication(s) not in chart: lisinopril
  ✗ ortho-0001/laterality-correct  [specialty=orthopedics, …]  1.00→0.00  presenting side "left" != expected "right"…
  ✗ ortho-0001/escalation-captured [specialty=orthopedics, …]  1.00→0.00  trigger dismissed with 'no action needed'…
  ✗ ortho-0001/note-completeness   [specialty=orthopedics, …]  1.00→0.25  laterality swapped, allergy omitted…
by slice:
  specialty=orthopedics: 4/4 regressed ✗
judge cost: $0.000707 (baseline $0.000709, Δ $-0.000001)
GATE: FAIL
```

## How it fits together

```
panels/                    versioned inputs + expectations (never run outputs)
   │  validate             schema + cross-references, CI-friendly
   ▼
run ─────────► your SUT (HTTP)          calibrate ──► gold set (author-reviewed)
   │  judge: deterministic + llm-rubric      │  precision/recall per check
   ▼                                         ▼
results.jsonl ◄────────────── thresholds tuned on evidence, not vibes
   │
   ▼
gate ──► diff vs baseline ──► exit 1 on regression (run it in YOUR workflow)
   │
   ▼
emit ──► runner-native configs (promptfoo today) · mutate ──► is the gate catching
                                                              degradations at all?
```

## Measured, not marketed

Numbers from this repo's own runs (judge: a mid-tier open model via OpenAI-compatible API):

| Claim                                               | Evidence                                                                                                                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full panel run costs ≈ **$0.001**                   | 4 encounters × 4 checks (2 deterministic, 2 LLM-rubric); measured $0.0007 judge cost — see `.paneldx/results.jsonl` after any `run`                                                                            |
| Judge calibration: **precision 1.00 / recall 1.00** | `panels/clinical-notes/gold/` — n=2 per check; small, growing, honestly labeled                                                                                                                                |
| Calibration catches miscalibration                  | Dogfood run flagged note-completeness 0.80 threshold on a [1,5] rubric → corrected to 0.75                                                                                                                     |
| Mutation suite is honest about misses               | 2/6 seeded degradations caught, 1 intermittently caught across stability runs, 3 **survived** — prompt-space mutants don't fool a robust SUT; context-space ones do. Run `mutate` to probe the harness + panel |
| 169 tests, deterministic                            | No network, no live LLM in CI; live-model smoke tests are opt-in only                                                                                                                                          |

## Commands

| Command     | What it does                                                              |
| ----------- | ------------------------------------------------------------------------- |
| `validate`  | Schema + cross-reference validation for one or more panels                |
| `run`       | Execute a panel against a system under test (`--dry-run` for the plan)    |
| `calibrate` | Judge self-calibration against the panel's gold set (live calls)          |
| `gate`      | Diff a candidate run against a baseline; exit 1 on regressions            |
| `mutate`    | Seeded degradations + stability runs: is the gate actually catching them? |
| `generate`  | LLM-assisted panel scaffolding from a use-case description                |
| `modify`    | Natural-language edits to an existing panel (same guardrails as generate) |
| `cohort`    | Synthea pipeline: generate a synthetic cohort → select → build encounters |
| `emit`      | Export a panel to runner-native formats (promptfoo today)                 |

## Panels

| Panel                                                                             | Content                                                                                                                        | Provenance                                                             |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| [`panels/clinical-notes`](panels/clinical-notes/)                                 | Ambient-visit → clinical note: hallucinated meds, laterality, escalation capture, completeness. 4 encounters with seeded traps | 1 hand-authored + 3 Synthea-derived (cohort pipeline), author-reviewed |
| [`panels/chartqa-grounding-med-fidelity`](panels/chartqa-grounding-med-fidelity/) | Chart-QA grounding + medication fidelity                                                                                       | `paneldx generate` output, reviewed                                    |

Panels contain **synthetic data only** (Synthea-derived or LLM-generated) — no PHI, ever.
Gold sets are author-reviewed with LLM assistance; no clinician review is claimed.

## Anatomy of a panel

```
taxonomy.yaml                        # repo-wide failure vocabulary (9 entries)
panels/clinical-notes/
├── panel.yaml                       # identity, task, judge defaults, check library
├── prompts/                         # judge prompts, one file per rubric check
├── gold/                            # calibration set: known-good/known-bad samples
└── encounters/ortho-0001/
    ├── encounter.yaml               # labels, inputs, facts, checks + thresholds
    ├── fhir.json                    # synthetic chart
    ├── transcript.md                # synthetic visit dialogue (seeded traps)
    ├── reference.md                 # optional gold-standard note
    └── scenario.md                  # trap spec (cohort-generated encounters only; ortho-0001 has none)
```

Checks are **deterministic** (rule-based, verified against the encounter's `facts`) or
**llm-rubric** (a judge model scores a prompt). Thresholds are 0..1; `1.0` is a hard gate.
Rubric checks declare `scoreRange` (default `[0, 1]`) when the judge returns another scale —
e.g. `[1, 5]` — and the harness normalizes as `(raw - min) / (max - min)`. The judge model
comes from `PANELDX_LLM_MODEL` at run time, never from panel content.

## Status

Pre-1.0. Everything in the demo works: validate, run, gate, calibrate, mutate, generate,
modify, cohort, emit. `schemaVersion` and panel versions stay at `0.1.0` until the first
public release; expect drift. Known limits: one emitter (promptfoo), tiny gold sets, and the
`cases` command is a stub.

## Docs site

`pnpm build:site` generates a static docs site (`site/`, gitignored) from the README,
`docs/`, the guides, and a panel index generated from `panels/*/panel.yaml` — with
client-side search. Deployment (GitHub Pages or paneldx.com) is a launch step; the site
is fully local until then.

## Layout

- `taxonomy.yaml` — repo-wide failure taxonomy
- `packages/core` — panel schema (zod → JSON Schema), validation, results format
- `packages/judge` — LLM client port, rubric/deterministic checks, generate/modify, cohort
- `packages/cli` — the `paneldx` CLI
- `packages/adapters` — runner emitters (dumb translators; no logic)
- `panels/` — versioned eval panels (content; semvered independently)
- `samples/` — starter wiring for popular eval tools (promptfoo, DeepEval, Inspect, observability)
- `examples/demo-sut` — reference system-under-test

## Dev

Requires Node 22.18+ (native TS execution) and pnpm 12.

```bash
pnpm install
pnpm check   # lint:fix + format + typecheck — run before pushing
pnpm test
```

CI runs checks only (`lint`, `format:check`, `typecheck`, `test`, `validate:panels`) — no live
LLM calls in CI, by policy. Autofix locally, verify in CI.

## Security

Synthetic data only — if real patient data ever appears here, it's a security incident.
See [SECURITY.md](SECURITY.md). LLM keys live only in your local, gitignored `.env`.

## License

[Apache-2.0](LICENSE)
