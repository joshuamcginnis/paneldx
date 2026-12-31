# Observability: langfuse / opik

Both langfuse and opik ingest scores/traces over OTLP or their SDKs. paneldx
stays the eval harness; they stay the observability stack. The bridge is
`results.jsonl` — every check record carries what a score needs: name, value,
pass/fail, comment, and metadata.

## Ingestion sketch

```python
import json
# langfuse example (opik's API is analogous): one score per check record
from langfuse import Langfuse

langfuse = Langfuse()  # your env config
lines = [json.loads(l) for l in open(".paneldx/results.jsonl") if l.strip()]
run, checks = lines[0], lines[1:]

for c in checks:
    langfuse.score(
        trace_id=None,                     # or attach to your production trace
        name=f"paneldx.{c['checkId']}",
        value=c["score"],
        comment=c["detail"],
        metadata={
            "runId": c["runId"],
            "panel": f"{c['panelId']}@{c['panelVersion']}",
            "encounter": c["encounterId"],
            "taxonomy": c["taxonomy"],
            "threshold": c["threshold"],
            "pass": c["pass"],
            **{f"label.{k}": v for k, v in c["labels"].items()},
        },
    )
```

## Why this split works

- **paneldx** owns: versioned panels, calibrated thresholds, the CI gate,
  measured judge cost.
- **langfuse/opik** own: production traces, dashboards, annotation queues.
- The join key is content: `panelId@panelVersion` + `encounterId` means a
  production failure can be traced back to the exact panel content that should
  have caught it — and into a new encounter (the calibration flywheel).

An OTel-native emitter (`emit --format otel-jsonl`) is on the research-informed
backlog; this JSONL bridge covers the same ground today.
