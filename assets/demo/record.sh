#!/usr/bin/env bash
# Records AND converts the paneldx ≤60s demo (end-to-end reproducible).
# Mock SUT (deterministic) + live judge (real measured cost).
# Usage: assets/demo/record.sh  →  assets/demo/paneldx-demo.cast + paneldx-demo.gif
set -u
cd "$(git rev-parse --show-toplevel)"

CAST=assets/demo/paneldx-demo.cast
GIF=assets/demo/paneldx-demo.gif

asciinema rec --overwrite --command "bash -c '
set -u
stty cols 100 rows 30 2>/dev/null || true
SUT=\"\"
trap \"kill \\\$SUT 2>/dev/null; wait \\\$SUT 2>/dev/null\" EXIT
clear
echo \"\$ # a PR degrades a prompt... the CI gate should fail\"
sleep 1

echo \"\$ node examples/demo-sut/src/index.ts --mode mock --mock-note good &\"
node examples/demo-sut/src/index.ts --mode mock --mock-note good >/dev/null 2>&1 &
SUT=\$!
sleep 1

echo \"\$ paneldx run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/baseline.jsonl\"
node packages/cli/src/index.ts run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/baseline.jsonl 2>/dev/null | grep -vE \"AI SDK\"
kill \$SUT 2>/dev/null; wait \$SUT 2>/dev/null
sleep 1

echo \"\"
echo \"# the degraded version (mock bad: laterality swap + hallucinated med + softened escalation)\"
echo \"\$ node examples/demo-sut/src/index.ts --mode mock --mock-note bad &\"
node examples/demo-sut/src/index.ts --mode mock --mock-note bad >/dev/null 2>&1 &
SUT=\$!
sleep 1

echo \"\$ paneldx run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/results.jsonl\"
node packages/cli/src/index.ts run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/results.jsonl 2>/dev/null | grep -vE \"AI SDK\" | tail -3
kill \$SUT 2>/dev/null; wait \$SUT 2>/dev/null
sleep 1

echo \"\"
echo \"\$ paneldx gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl\"
GATE_OUT=\$(mktemp)
node packages/cli/src/index.ts gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl >\$GATE_OUT 2>/dev/null
CODE=\$?
grep -vE \"AI SDK\" \$GATE_OUT
rm -f \$GATE_OUT
echo \"exit code: \$CODE\"
sleep 2
'" "$CAST"
echo "recorded: $CAST"
agg --speed 1.2 --font-size 16 "$CAST" "$GIF"
echo "converted: $GIF"
