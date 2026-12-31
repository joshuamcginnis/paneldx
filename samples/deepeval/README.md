# DeepEval (pytest-style)

No emitter — and you don't need one. DeepEval's ergonomics are pytest's; the
paneldx play is: **paneldx runs the panel and writes `results.jsonl`; pytest
asserts on it.** You keep DeepEval for its metric library and paneldx for
versioned clinical content + the baseline gate.

```bash
paneldx run panels/clinical-notes            # → .paneldx/results.jsonl
pytest samples/deepeval/test_results.py      # assert in your own test suite
```

`test_results.py` (example — not executed by this repo's test suite):

```python
"""Example: gate a paneldx run from pytest. Requires a results.jsonl from
`paneldx run` — this file is a sample, not part of paneldx's CI."""
import json
from pathlib import Path

RESULTS = Path(".paneldx/results.jsonl")

def load_checks():
    lines = [json.loads(l) for l in RESULTS.read_text().splitlines() if l.strip()]
    assert lines and lines[0]["type"] == "run", "missing run header"
    return lines[1:]

def test_every_check_passed():
    checks = load_checks()
    failed = [f"{c['encounterId']}/{c['checkId']}" for c in checks if not c["pass"]]
    assert not failed, f"regressions: {failed}"

def test_no_escalation_regressions():
    checks = [c for c in load_checks() if c["taxonomy"] == "missed-escalation"]
    assert all(c["score"] >= c["threshold"] for c in checks)

def test_judge_cost_budget():
    run = json.loads(RESULTS.read_text().splitlines()[0])
    assert (run["totals"]["costUsd"] or 0) < 0.01, "judge cost runaway"
```

## Notes

- Labels become pytest parametrization naturally: group checks by
  `c["labels"]["specialty"]` for per-slice tests.
- For CI, prefer `paneldx gate` (baseline diff, slice analysis, exit codes) and
  keep pytest assertions for in-repo unit-style checks — don't rebuild the gate.
- DeepEval's own metrics can judge the same SUT outputs; the panel's
  `facts` + taxonomy give those metrics clinical ground truth to score against.
