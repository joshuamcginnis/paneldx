"""Example: ingest paneldx check records as langfuse scores (opik analogous).
Requires a results.jsonl from `paneldx run` and the langfuse SDK.
API shape follows langfuse-python v3 (create_score) — check your SDK version.
This file is a sample, not part of paneldx's CI."""
import json

from langfuse import Langfuse

langfuse = Langfuse()  # your env config
lines = [json.loads(l) for l in open(".paneldx/results.jsonl") if l.strip()]
run, checks = lines[0], lines[1:]

for c in checks:
    langfuse.create_score(
        name=f"paneldx.{c['checkId']}",
        value=c["score"],
        trace_id="<your production trace id>",  # trace-level scores require one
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
