#!/usr/bin/env bash
# Records AND converts the paneldx ≤60s demo (end-to-end reproducible).
# The demo itself lives in script.sh (edit there); this is just record + convert.
# Usage: assets/demo/record.sh  →  assets/demo/paneldx-demo.cast + paneldx-demo.gif
#
# Prerequisites: pnpm install; asciinema + agg (brew install asciinema agg);
# a live judge in .env (PANELDX_LLM_API_KEY/BASE_URL/MODEL — any
# OpenAI-compatible endpoint; ~$0.002 per recording).
set -u
cd "$(git rev-parse --show-toplevel)"

CAST=assets/demo/paneldx-demo.cast
GIF=assets/demo/paneldx-demo.gif

[ -f .env ] || echo "warn: no .env — judge calls will fail (see .env.example)"
asciinema rec --overwrite --command "bash assets/demo/script.sh" "$CAST"
echo "recorded: $CAST"
agg --speed 1.5 --font-size 16 "$CAST" "$GIF"
echo "converted: $GIF"
