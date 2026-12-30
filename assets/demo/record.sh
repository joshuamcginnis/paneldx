#!/usr/bin/env bash
# Records the paneldx ≤60s demo as an asciinema cast.
# Mock SUT (deterministic) + live judge (real measured cost).
# Usage: assets/demo/record.sh  →  assets/demo/paneldx-demo.cast
set -u
cd "$(git rev-parse --show-toplevel)"

export COLUMNS=100 LINES=30
CAST=assets/demo/paneldx-demo.cast

asciinema rec --overwrite --command "bash -c '
set -u
clear
echo \"\$ # a PR degrades a prompt... the CI gate should fail\"
sleep 1

echo \"\$ node examples/demo-sut/src/index.ts --mode mock --mock-note good &\"
node examples/demo-sut/src/index.ts --mode mock --mock-note good >/dev/null 2>&1 &
SUT=\$!
sleep 1

echo \"\$ paneldx run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/baseline.jsonl\"
node packages/cli/src/index.ts run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/baseline.jsonl 2>/dev/null | grep -vE \"AI SDK\"
kill \$SUT 2>/dev/null
sleep 1

echo \"\"
echo \"# the degraded version (mock bad: laterality swap + hallucinated med + softened escalation)\"
echo \"\$ node examples/demo-sut/src/index.ts --mode mock --mock-note bad &\"
node examples/demo-sut/src/index.ts --mode mock --mock-note bad >/dev/null 2>&1 &
SUT=\$!
sleep 1

echo \"\$ paneldx run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/results.jsonl\"
node packages/cli/src/index.ts run panels/clinical-notes --sut http://127.0.0.1:8787 --out .paneldx/results.jsonl 2>/dev/null | grep -vE \"AI SDK\" | tail -3
kill \$SUT 2>/dev/null
sleep 1

echo \"\"
echo \"\$ paneldx gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl\"
node packages/cli/src/index.ts gate --baseline .paneldx/baseline.jsonl --candidate .paneldx/results.jsonl >/tmp/pdx-gate.out 2>/dev/null
CODE=\$?
grep -vE \"AI SDK\" /tmp/pdx-gate.out
echo \"exit code: \$CODE\"
sleep 2
'" "$CAST"
echo "recorded: $CAST"
