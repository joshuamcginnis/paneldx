# Observability: langfuse / opik

Both langfuse and opik ingest scores/traces over OTLP or their SDKs. paneldx
stays the eval harness; they stay the observability stack. The bridge is
`results.jsonl` — every check record carries what a score needs: name, value,
pass/fail, comment, and metadata.

**Prereq:** a `.paneldx/results.jsonl` — start `examples/demo-sut` and set
`PANELDX_LLM_*` (see [the walkthrough](../../docs/evaluate-a-model-in-a-day.md)).

## Ingestion sketch

[`ingest.py`](ingest.py) (a real file in this directory; a sample, not part of
paneldx's CI) maps each check record to a langfuse score
(`create_score`, langfuse-python v3 — method names vary by SDK version, and
trace-level scores require a `trace_id`; opik's API is analogous):

- `name`: `paneldx.<checkId>`
- `value`: the normalized score; `comment`: the judge detail
- `metadata`: `runId`, `panelId@panelVersion`, `encounterId`, `taxonomy`,
  `threshold`, `pass`, and every encounter label as `label.<key>`

## Why this split works

- **paneldx** owns: versioned panels, calibrated thresholds, the CI gate,
  measured judge cost.
- **langfuse/opik** own: production traces, dashboards, annotation queues.
- The join key is content: `panelId@panelVersion` + `encounterId` means a
  production failure can be traced back to the exact panel content that should
  have caught it — and into a new encounter (the calibration flywheel).

A future OTel-native emitter (`paneldx emit otel-jsonl <panel>`) is on the
research-informed backlog; this JSONL bridge covers the same ground today.
