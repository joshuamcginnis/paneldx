![paneldx — Run the panel before you ship](assets/brand/banner.svg)

# paneldx

> Brand assets live in [`assets/brand/`](assets/brand/) — `banner.svg` (header above) and
> `social-card.svg` + rendered `social-card.png` (upload the PNG under repo **Settings →
> Social preview**; GitHub accepts PNG/JPG/GIF only).

![Demo: a degraded SUT output fails the CI gate with a slice-level diff and measured cost](assets/demo/paneldx-demo.gif)

**Run the panel before you ship.**

paneldx is versioned clinical eval panels + a thin harness: synthetic PHI-free patient
encounters, clinician-style rubrics, and a named failure taxonomy — plugged into the eval
runner and observability stack you already run, with a pass/fail gate on every PR.

Status: pre-1.0. Live runs, gate, calibration, mutation suite, and the GitHub
Action all work (see the demo above); the first panel is `panels/clinical-notes`.

## Getting started

Prerequisites: Node 22.18+ and pnpm 12.

```bash
git clone git@github.com:joshuamcginnis/paneldx.git && cd paneldx
pnpm install

# validate the example panel (schema + cross-references)
pnpm validate:panels

# see the execution plan for a run (no LLM calls)
pnpm paneldx run panels/clinical-notes --dry-run
```

### Anatomy of a panel

```
taxonomy.yaml                       # repo-wide failure vocabulary
panels/clinical-notes/
├── panel.yaml                      # identity, task, judge defaults, check library
├── prompts/                        # judge prompts, one file per rubric check
└── encounters/ortho-0001/          # one synthetic patient encounter
    ├── encounter.yaml              # labels, inputs, facts, checks + thresholds
    ├── fhir.json                   # synthetic chart
    ├── transcript.md               # synthetic visit dialogue (with seeded traps)
    └── reference.md                # optional gold-standard note
```

Checks come in two types: **deterministic** (rule-based, verified against the encounter's
`facts` — no clinical judgment needed) and **llm-rubric** (a judge model scores a prompt).
Thresholds are 0..1; `1.0` is a hard gate. Rubric checks declare `scoreRange` (default
`[0, 1]`) when the judge returns another scale — e.g. `[1, 5]` — and the harness normalizes
as `(raw - min) / (max - min)`. The judge model comes from `PANELDX_LLM_MODEL` at run time,
never from panel content. Each encounter subscribes to checks from the panel's library and
can override thresholds.

### Add your own encounter

1. `mkdir panels/clinical-notes/encounters/<your-id>`
2. Add `encounter.yaml` (copy `ortho-0001`'s as a starting point) plus your transcript/chart files
3. Fill in `facts` for any deterministic checks you apply — `pnpm validate:panels` will tell you what's missing
4. Run `pnpm validate:panels` — it catches unknown checks, missing files, and bad thresholds

## Layout

- `taxonomy.yaml` — repo-wide failure taxonomy
- `packages/core` — panel schema (zod → JSON Schema), validation
- `packages/cli` — `paneldx` CLI (`validate`, `run`, `generate`, `cases`, `gate`)
- `panels/` — versioned eval panels (content; semvered independently)
- `examples/demo-sut` — reference system-under-test for local + mutation testing
- `apps/` — dashboard (deferred milestone)

## Dev

Requires Node 24+ (dev; native TS execution) and pnpm 12.

```bash
pnpm install
pnpm check   # autofix + format + typecheck (run before pushing)
pnpm test
```

CI runs checks only (`lint`, `format:check`, `typecheck`, `test`) — autofix locally, verify in CI.
