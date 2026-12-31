#!/usr/bin/env bash
# The demo itself (recorded by record.sh). Mock target (deterministic) + live judge
# (real measured cost). Interstitial cards pace the story; flag-free run/gate
# show off the slim CLI. Keep under ~60s of visible content (agg --speed compresses).
#
# Card text is ASCII-only: printf '%-66s' pads by BYTES, so multibyte chars
# (em-dashes, middots) break the box alignment.
set -u
cd "$(git rev-parse --show-toplevel)"

BOLD=$(printf '\033[1m')
DIM=$(printf '\033[2m')
TEAL=$(printf '\033[36m')
RESET=$(printf '\033[0m')

card() {
  # interstitial step card: title + one-liner, boxed, 1.8s beat.
  # `clear` is a silent no-op under asciinema's TERM; erase explicitly.
  printf '\033[2J\033[3J\033[H'
  printf '\n\n\n\n\n\n'
  printf "        ${DIM}┌────────────────────────────────────────────────────────────────────┐${RESET}\n"
  printf "        ${DIM}│${RESET}${TEAL}${BOLD}  %-66s${RESET}${DIM}│${RESET}\n" "$1"
  printf "        ${DIM}│${RESET}${DIM}  %-66s${RESET}${DIM}│${RESET}\n" "$2"
  printf "        ${DIM}└────────────────────────────────────────────────────────────────────┘${RESET}\n"
  sleep 1.8
}

target=""
GATE_OUT=""
cleanup() {
  kill $target 2>/dev/null; wait $target 2>/dev/null
  [ -n "$GATE_OUT" ] && rm -f "$GATE_OUT"
}
trap cleanup EXIT

# preflight: a stale listener on :8787 would make the demo record against the
# wrong server (target start fails silently into /dev/null)
if command -v lsof >/dev/null && lsof -i :8787 >/dev/null 2>&1; then
  echo "warn: something is already listening on :8787; kill it first (stale demo-target?)"
fi

card "paneldx" "run the panel before you ship - versioned clinical eval panels"

card "1 - validate" "schema + cross-references - before a cent is spent"
echo "$ paneldx validate panels/clinical-notes"
node packages/cli/src/index.ts validate panels/clinical-notes
sleep 2

card "2 - run" "the judge grades the target's notes - measured cost, every run"
echo "$ node examples/demo-target/src/index.ts --mode mock --mock-note good &"
node examples/demo-target/src/index.ts --mode mock --mock-note good >/dev/null 2>&1 &
target=$!
sleep 1
echo "$ paneldx run panels/clinical-notes --out .paneldx/baseline.jsonl"
# mock mode serves the ortho canned note for every encounter (a demo-target
# limitation); show the green lines + summary; the recorded baseline artifact
# is complete and the gate diff stays honest. NOTE: the CLI's stdout is a pipe
# here, so marks are the ASCII fallback ("PASS"), not ✓.
node packages/cli/src/index.ts run panels/clinical-notes --out .paneldx/baseline.jsonl 2>/dev/null | grep -E "PASS|checks passed|results:"
kill $target 2>/dev/null; wait $target 2>/dev/null; target=""
sleep 3

card "3 - the PR degrades the prompt" "laterality swap + hallucinated med + softened escalation"
echo "$ node examples/demo-target/src/index.ts --mode mock --mock-note bad &"
node examples/demo-target/src/index.ts --mode mock --mock-note bad >/dev/null 2>&1 &
target=$!
sleep 1
echo "$ paneldx run panels/clinical-notes"
node packages/cli/src/index.ts run panels/clinical-notes 2>/dev/null | grep -vE "AI SDK" | tail -3
kill $target 2>/dev/null; wait $target 2>/dev/null; target=""
sleep 3

card "4 - gate" "diff vs baseline - exit 1 on regression"
echo "$ paneldx gate"
GATE_OUT=$(mktemp)
node packages/cli/src/index.ts gate >"$GATE_OUT" 2>/dev/null
CODE=$?
grep -vE "AI SDK" "$GATE_OUT"
rm -f "$GATE_OUT"; GATE_OUT=""
echo "exit code: $CODE"
sleep 4

card "regressions caught - sliced by label - cost measured" "github.com/joshuamcginnis/paneldx"
