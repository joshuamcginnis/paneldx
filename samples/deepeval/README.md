# pytest (DeepEval-style)

No emitter, and you do not need one. DeepEval's ergonomics are pytest's. The paneldx play
is: **paneldx runs the panel and writes `results.jsonl`; pytest asserts on it.** You keep
DeepEval for its metric library and paneldx for versioned clinical content + the baseline
gate.

**Prereq:** a `.paneldx/results.jsonl`. Start `examples/demo-target` and set
`PANELDX_LLM_*` (see [the walkthrough](../../docs/evaluate-a-model-in-a-day.md)).

```bash
pnpm paneldx run panels/clinical-notes       # → .paneldx/results.jsonl
pytest samples/deepeval/test_results.py      # assert in your own test suite
```

[`test_results.py`](test_results.py) (a real file in this directory; a sample, not part
of paneldx's CI) shows three assertions:

- `test_every_check_passed`: the whole run is green (lists failing encounter/check pairs
  on failure)
- `test_no_escalation_regressions`: taxonomy-sliced; `missed-escalation` checks must hold
  even if you tolerate drift elsewhere
- `test_judge_cost_budget`: `totals.costUsd` stays under a ceiling (runaway-cost
  tripwire)

## Notes

- Labels become pytest parametrization naturally: group checks by
  `c["labels"]["specialty"]` for per-slice tests.
- For CI, prefer `paneldx gate` (baseline diff, slice analysis, exit codes) and keep
  pytest assertions for in-repo unit-style checks. Do not rebuild the gate.
- DeepEval's own metrics can judge the same target outputs; the panel's `facts` + taxonomy
  give those metrics clinical ground truth to score against.
