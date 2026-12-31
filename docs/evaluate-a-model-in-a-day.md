# Evaluate a new model in a day

The goal: by end of day, you have a versioned clinical regression suite running against your
system, a baseline, and a gate you can wire into CI. This walkthrough uses
`panels/clinical-notes` and the reference target; swap in your own endpoint where noted.

Time budget: ~30 min setup, ~1 hr first calibrated run, the rest is iterating on thresholds.

## 0. Prerequisites (10 min)

- Node 22.18+ and pnpm 12
- A judge endpoint: any OpenAI-compatible API (hosted or local). paneldx never names or
  requires a specific provider.
- Your system (the target) behind an OpenAI-compatible chat endpoint (see §2).

```bash
git clone https://github.com/joshuamcginnis/paneldx.git && cd paneldx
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

## 1. First live run against the reference target (15 min, ~$0.001)

The repo ships `examples/demo-target`, a small OpenAI-compatible server (~300 lines). Its
**default is mock mode**: it serves a canned note. Free, deterministic, no drafting. Add
`--mode live` to have it draft notes through your `PANELDX_LLM_*` endpoint:

```bash
node examples/demo-target/src/index.ts &                # http://127.0.0.1:8787, mock mode
pnpm paneldx run panels/clinical-notes --target http://127.0.0.1:8787
kill %1                                              # stop the demo target when done
```

`--target` defaults to the demo-target address (`http://127.0.0.1:8787`) with a printed note;
pass it explicitly for your own system. (`TARGET_URL` appears only in the promptfoo config
from `paneldx emit`, not in the runner.)

Every check result lands in `.paneldx/results.jsonl` with score, threshold, and pass/fail.
Rubric checks also record judge detail, token usage, and cost when the endpoint reports
them. Deterministic checks are local rules: no judge, no tokens. In mock mode the ~$0.001
is judge-only spend.

## 2. Point it at YOUR system (30–60 min)

The target contract is deliberately boring. If your system can sit behind an
OpenAI-compatible endpoint, paneldx can evaluate it:

```
POST {TARGET_URL}/v1/chat/completions
{ "model": "paneldx-target",
  "messages": [{ "role": "user",
    "content": "VISIT TRANSCRIPT:\n…\n\nPATIENT CHART (FHIR):\n…" }] }

→ 200 { "choices": [{ "message": { "content": "<the clinical note>" } }] }
```

- Errors map by status: 429/5xx are retried, 401/403 fail fast.
- The `model` field is a fixed placeholder; route however you like.
- `--target` overrides the default `http://127.0.0.1:8787` (`TARGET_URL` applies only to the
  promptfoo config from `paneldx emit`).

If your system is not HTTP-shaped, write a thin adapter (the demo target is ~300 lines) or
export panel inputs with `paneldx emit promptfoo panels/clinical-notes` and run them
through your own harness instead.

## 3. Establish the baseline (15 min)

Run the panel on the build you currently trust, then bootstrap the first baseline by hand.
`gate` refuses to run against a missing baseline, and `--update-baseline` only copies after
a _passing_ gate. There is no zero-to-baseline path through `gate` alone:

```bash
pnpm paneldx run panels/clinical-notes --target http://127.0.0.1:8787
cp .paneldx/results.jsonl .paneldx/baseline.jsonl
```

From then on, `gate` diffs every candidate run against the baseline, and promotes it after
a passing gate when you ask it to:

```bash
pnpm paneldx gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl \
  --update-baseline .paneldx/baseline.jsonl
```

Pass→fail flips are regressions, sliced by every encounter label (specialty, language,
input_length, …), with judge cost deltas. Exit code 1 on any regression.

## 4. Calibrate the judge (1 hr, a few cents)

Thresholds set by vibes fail silently. Each rubric check has a gold set in
`panels/clinical-notes/gold/`: known-good and known-bad outputs with author-reviewed
verdicts:

```bash
pnpm paneldx calibrate panels/clinical-notes
```

You get precision/recall per check at its current `defaultThreshold`. Calibration evaluates
the default only; per-encounter overrides are gate-time and do not affect these numbers.
If recall < 1.0, your threshold is too strict (good notes fail). If precision < 1.0, it is
too lenient. Adjust `defaultThreshold` in `panel.yaml` and re-run. This loop is how the
repo's own `note-completeness` threshold got corrected from 0.80 to 0.75: the gold set
caught a scale/normalization mismatch a human eyeballing would have missed.

Gold sets are author-reviewed with LLM assistance. Small, reviewed, and meant to grow. Add
entries whenever you disagree with a judge verdict; that is the calibration flywheel.

## 5. Prove the gate catches failures (30 min)

A gate that never fails is decoration. The mutation suite degrades the **bundled demo-target**
in seeded ways (laterality swap, dropped chart context, hallucination bait, …). It spawns
its own degraded instances and takes no `--target`. It is a harness/panel self-check, not a
probe of your system:

```bash
pnpm paneldx mutate panels/clinical-notes
```

Read the survivors carefully. They tell you which failure modes your current checks are
blind to. (Honest example from this repo: prompt-space mutants mostly fail to change a
strong model's output; context-space degradations get caught. That finding shaped the
check library.)

## 6. Wire the gate into CI (15 min)

paneldx ships no GitHub Action. Run the gate in your own workflow, with your own key.
`run` is the step that makes judge calls, so the env lives there; `gate` is pure file
diffing. The target endpoint must be reachable from the runner (start it as a service, or
point `--target` at a deployed instance):

```yaml
# .github/workflows/eval-gate.yml (your repo)
- run: node examples/demo-target/src/index.ts & # or your own target, however it's served
- run: pnpm paneldx run panels/clinical-notes --target http://127.0.0.1:8787
  env:
    PANELDX_LLM_API_KEY: ${{ secrets.YOUR_JUDGE_KEY }}
    PANELDX_LLM_BASE_URL: ${{ vars.YOUR_JUDGE_BASE_URL }}
    PANELDX_LLM_MODEL: ${{ vars.YOUR_JUDGE_MODEL }}
- run: pnpm paneldx gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl
```

Decide your baseline-refresh policy explicitly and write it down in your repo:
`--update-baseline` on merge to main (auto), or a reviewed PR that updates the committed
baseline (auditable).

## Where next

- [Adapting panels](adapting-panels.md): your specialty, your encounters, your traps
- [Schema reference](schema-reference.md): every field, exactly
- `panels/chartqa-grounding-med-fidelity/`: a panel scaffolded end-to-end by
  `paneldx generate`, useful as a second example
