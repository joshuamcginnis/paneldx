# Starter samples: paneldx alongside your eval stack

paneldx's philosophy: **panels are the source of truth; runners are interchangeable.**
These samples show the wiring for popular tools. No new emitters, no lock-in; each sample
stands on its own.

| Tool                              | Sample              | Shape                                             |
| --------------------------------- | ------------------- | ------------------------------------------------- |
| [promptfoo](promptfoo/)           | first-class emitter | `paneldx emit promptfoo` → runner-native config   |
| [DeepEval](deepeval/)             | pytest-style        | run paneldx → assert on `results.jsonl` in pytest |
| [Inspect](inspect/)               | research-grade      | run paneldx → ingest `results.jsonl` for analysis |
| [langfuse / opik](observability/) | observability       | `results.jsonl` → scores/traces ingestion         |

The contract everything consumes: `.paneldx/results.jsonl`, one `run` header line plus
one `check` line per check execution (score, threshold, pass, detail, labels, cost).
Field-by-field: [schema reference](../docs/schema-reference.md#resultsjsonl-run-output--never-committed-to-panels).
