# Evaluate a new model in a day

The goal: by end of day, you have a versioned clinical regression suite running against your
system, a baseline, and a gate you can wire into CI. This walkthrough uses
`panels/clinical-notes` and the reference SUT; swap in your own endpoint where noted.

Time budget: ~30 min setup, ~1 hr first calibrated run, the rest is iterating on thresholds.

## 0. Prerequisites (10 min)

- Node 22.18+ and pnpm 12
- A judge endpoint: any OpenAI-compatible API (hosted or local). paneldx never names or
  requires a specific provider.
- Your system under test (SUT) behind an OpenAI-compatible chat endpoint (see §2).

```bash
git clone git@github.com:joshuamcginnis/paneldx.git && cd paneldx
pnpm install
cp .env.example .env
```

Edit `.env`:

```bash
PANELDX_LLM_API_KEY=...        # judge endpoint key (gitignored; never committed)
PANELDX_LLM_BASE_URL=...       # e.g. https://your-endpoint/v1  (no trailing path needed)
PANELDX_LLM_MODEL=...          # the judge model name
```

Sanity check, no LLM calls, no cost:

```bash
pnpm validate:panels
pnpm paneldx run panels/clinical-notes --dry-run
```

## 1. First live run against the reference SUT (15 min, ~$0.001)

The repo ships `examples/demo-sut`, a tiny OpenAI-compatible server that drafts clinical
notes from transcripts:

```bash
node examples/demo-sut/src/index.ts &      # listens on http://127.0.0.1:8787
pnpm paneldx run panels/clinical-notes     # writes .paneldx/results.jsonl
```

Every check result lands in `results.jsonl` with score, threshold, pass/fail, judge detail,
token usage, and cost. This file is the diffable artifact everything else consumes.

## 2. Point it at YOUR system (30–60 min)

The SUT contract is deliberately boring — if your system can sit behind an OpenAI-compatible
endpoint, paneldx can evaluate it:

```
POST {SUT_URL}/v1/chat/completions
{ "model": "paneldx-sut",
  "messages": [{ "role": "user",
    "content": "VISIT TRANSCRIPT:\n…\n\nPATIENT CHART (FHIR):\n…" }] }

→ 200 { "choices": [{ "message": { "content": "<the clinical note>" } }] }
```

- Errors map by status: 429/5xx are retried, 401/403 fail fast.
- The `model` field is a fixed placeholder; route however you like.
- `SUT_URL` env or `--sut` flag overrides the default `http://127.0.0.1:8787`.

If your system isn't HTTP-shaped, write a thin adapter (the demo SUT is ~100 lines) or export
panel inputs with `paneldx emit promptfoo panels/clinical-notes` and run them through your
own harness instead.

## 3. Establish the baseline (15 min)

Run the panel on the build you currently trust, then bless it:

```bash
pnpm paneldx run panels/clinical-notes
pnpm paneldx gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl \
  --update-baseline .paneldx/baseline.jsonl
```

From now on, `gate` diffs every candidate run against this baseline: pass→fail flips are
regressions, sliced by every encounter label (specialty, language, input_length, …), with
judge cost deltas. Exit code 1 on any regression.

## 4. Calibrate the judge (1 hr, a few cents)

Thresholds set by vibes fail silently. Each rubric check has a gold set in
`panels/clinical-notes/gold/` — known-good and known-bad outputs with author-reviewed
verdicts:

```bash
pnpm paneldx calibrate panels/clinical-notes
```

You get precision/recall per check at its current threshold. If recall < 1.0, your threshold
is too strict (good notes fail); if precision < 1.0, too lenient. Adjust `defaultThreshold`
in `panel.yaml` (or per-encounter overrides) and re-run. This loop is how the repo's own
`note-completeness` threshold got corrected from 0.80 to 0.75 — the gold set caught a
scale/normalization mismatch a human eyeballing would have missed.

Gold sets are author-reviewed with LLM assistance — small, honest, and meant to grow. Add
entries whenever you disagree with a judge verdict; that's the calibration flywheel.

## 5. Prove the gate catches failures (30 min)

A gate that never fails is decoration. The mutation suite degrades the SUT in seeded ways
(laterality swap, dropped chart context, hallucination bait, …) and reports caught vs
survived:

```bash
pnpm paneldx mutate panels/clinical-notes
```

Read the survivors carefully — they tell you which failure modes your current checks are
blind to. (Honest example from this repo: prompt-space mutants mostly survive a robust
model; context-space degradations get caught. That finding shaped the check library.)

## 6. Wire the gate into CI (15 min)

paneldx ships no GitHub Action — run the gate in your own workflow, with your own key:

```yaml
# .github/workflows/eval-gate.yml (your repo)
- run: pnpm paneldx run panels/clinical-notes
- run: pnpm paneldx gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl
  env:
    PANELDX_LLM_API_KEY: ${{ secrets.YOUR_JUDGE_KEY }}
    PANELDX_LLM_BASE_URL: ${{ vars.YOUR_JUDGE_BASE_URL }}
    PANELDX_LLM_MODEL: ${{ vars.YOUR_JUDGE_MODEL }}
```

Decide your baseline-refresh policy explicitly: `--update-baseline` on merge to main (auto),
or a reviewed PR that updates the committed baseline (auditable). The repo's own policy is
the second — baselines are content, and content changes get reviewed.

## Where next

- [Adapting panels](adapting-panels.md) — your specialty, your encounters, your traps
- [Schema reference](schema-reference.md) — every field, exactly
- `panels/chartqa-grounding-med-fidelity/` — a panel scaffolded end-to-end by
  `paneldx generate`, useful as a second example
