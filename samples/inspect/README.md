# Inspect (research-grade evals)

Inspect's model is datasets/solvers/scorers with rich log analysis. paneldx's is
versioned content + a thin gate. They compose: **paneldx produces the run;
Inspect-style analysis consumes the artifact.**

## The pattern

```bash
paneldx run panels/clinical-notes --out .paneldx/results.jsonl
```

`results.jsonl` is a stable, documented format (one `run` header + one `check`
record per execution — see the schema reference). Analysis sketch:

```python
import json

lines = [json.loads(l) for l in open(".paneldx/results.jsonl") if l.strip()]
run, checks = lines[0], lines[1:]

# per-taxonomy failure table
from collections import Counter
fails = Counter(c["taxonomy"] for c in checks if not c["pass"])
print(run["totals"], dict(fails))

# slice by any encounter label
by_specialty = Counter(
    (c["labels"].get("specialty"), c["pass"]) for c in checks
)
```

## When to use which

- **paneldx**: the regression gate in CI, versioned clinical panels, calibrated
  thresholds, mutation testing ("is the gate catching degradations?").
- **Inspect**: exploratory evals, solver/scorer research, sandboxed agent tasks,
  transcript-level log inspection.

If you outgrow the JSONL slice, `paneldx emit` is where a native Inspect exporter
would live (dumb translator, schema is the contract) — contributions welcome.
