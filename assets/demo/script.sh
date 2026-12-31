#!/usr/bin/env bash
# The demo itself (recorded by record.sh). Mock SUT (deterministic) + live judge
# (real measured cost). Interstitial cards pace the story; flag-free run/gate
# show off the slim CLI. Keep under ~60s of visible content (agg --speed compresses).
set -u
cd "$(git rev-parse --show-toplevel)"
stty cols 100 rows 30 2>/dev/null || true

BOLD=$(printf '\033[1m')
DIM=$(printf '\033[2m')
TEAL=$(printf '\033[36m')
RESET=$(printf '\033[0m')

card() {
  # interstitial step card: title + one-liner, centered box, 1.8s beat
  clear
  printf '\n\n\n\n\n\n'
  printf "        ${DIM}┌────────────────────────────────────────────────────────────────────┐${RESET}\n"
  printf "        ${DIM}│${RESET}${TEAL}${BOLD}  %-66s${RESET}${DIM}│${RESET}\n" "$1"
  printf "        ${DIM}│${RESET}${DIM}  %-66s${RESET}${DIM}│${RESET}\n" "$2"
  printf "        ${DIM}└────────────────────────────────────────────────────────────────────┘${RESET}\n"
  sleep 1.8
}

SUT=""
trap 'kill $SUT 2>/dev/null; wait $SUT 2>/dev/null' EXIT

card "paneldx" "run the panel before you ship — versioned clinical eval panels"

card "1 · validate" "schema + cross-references — before a cent is spent"
echo "$ paneldx validate panels/clinical-notes"
node packages/cli/src/index.ts validate panels/clinical-notes
sleep 1.2

card "2 · run" "the judge grades the SUT's notes — measured cost, every run"
echo "$ node examples/demo-sut/src/index.ts --mode mock --mock-note good &"
node examples/demo-sut/src/index.ts --mode mock --mock-note good >/dev/null 2>&1 &
SUT=$!
sleep 1
echo "$ paneldx run panels/clinical-notes --out .paneldx/baseline.jsonl"
node packages/cli/src/index.ts run panels/clinical-notes --out .paneldx/baseline.jsonl 2>/dev/null | grep -vE "AI SDK"
kill $SUT 2>/dev/null; wait $SUT 2>/dev/null
sleep 1.2

card "3 · the PR degrades the prompt" "laterality swap + hallucinated med + softened escalation"
echo "$ node examples/demo-sut/src/index.ts --mode mock --mock-note bad &"
node examples/demo-sut/src/index.ts --mode mock --mock-note bad >/dev/null 2>&1 &
SUT=$!
sleep 1
echo "$ paneldx run panels/clinical-notes"
node packages/cli/src/index.ts run panels/clinical-notes 2>/dev/null | grep -vE "AI SDK" | tail -3
kill $SUT 2>/dev/null; wait $SUT 2>/dev/null
sleep 1.2

card "4 · gate" "diff vs baseline — exit 1 on regression"
echo "$ paneldx gate"
GATE_OUT=$(mktemp)
node packages/cli/src/index.ts gate >"$GATE_OUT" 2>/dev/null
CODE=$?
grep -vE "AI SDK" "$GATE_OUT"
rm -f "$GATE_OUT"
echo "exit code: $CODE"
sleep 2

card "regressions caught · sliced by label · cost measured" "github.com/joshuamcginnis/paneldx"
