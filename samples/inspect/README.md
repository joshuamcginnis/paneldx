# Inspect (research-grade evals)

Inspect's model is datasets/solvers/scorers with rich log analysis. paneldx's is
versioned content + a thin gate. They compose: **paneldx produces the run;
Inspect-style analysis consumes the artifact.**

**Prereq:** a `.paneldx/results.jsonl` — start `examples/demo-sut` and set
`PANELDX_LLM_*` (see [the walkthrough](../../docs/evaluate-a-model-in-a-day.md)).

## The pattern

```bash
pnpm paneldx run panels/clinical-notes       # → .paneldx/results.jsonl
python samples/inspect/analyze.py
```

`results.jsonl` is a stable, documented format (one `run` header + one `check`
record per execution — see the schema reference). [`analyze.py`](analyze.py)
(a real file in this directory; a sample, not part of paneldx's CI) shows a
per-taxonomy failure table and label slicing — the two cuts that answer
"what regressed, and where."

## When to use which

- **paneldx**: the regression gate in CI, versioned clinical panels, calibrated
  thresholds, mutation testing ("is the gate catching degradations?").
- **Inspect**: exploratory evals, solver/scorer research, sandboxed agent tasks,
  transcript-level log inspection.

If you outgrow the JSONL slice, a native Inspect exporter would live in
`paneldx emit` (dumb translator, schema is the contract) — contributions welcome.
