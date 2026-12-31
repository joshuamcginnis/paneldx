"""Example: Inspect-style analysis over a paneldx run. Requires a results.jsonl
from `paneldx run` — this file is a sample, not part of paneldx's CI."""
import json
from collections import Counter

lines = [json.loads(l) for l in open(".paneldx/results.jsonl") if l.strip()]
run, checks = lines[0], lines[1:]

# per-taxonomy failure table
fails = Counter(c["taxonomy"] for c in checks if not c["pass"])
print(run["totals"], dict(fails))

# slice by any encounter label
by_specialty = Counter((c["labels"].get("specialty"), c["pass"]) for c in checks)
print(dict(by_specialty))
