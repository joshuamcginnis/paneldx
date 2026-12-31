#!/usr/bin/env bash
# Records AND converts the paneldx ≤60s demo (end-to-end reproducible).
# The demo itself lives in script.sh (edit there); this is just record + convert.
# Usage: assets/demo/record.sh  →  assets/demo/paneldx-demo.cast + paneldx-demo.gif
set -u
cd "$(git rev-parse --show-toplevel)"

CAST=assets/demo/paneldx-demo.cast
GIF=assets/demo/paneldx-demo.gif

chmod +x assets/demo/script.sh
asciinema rec --overwrite --command "bash assets/demo/script.sh" "$CAST"
echo "recorded: $CAST"
agg --speed 1.5 --font-size 16 "$CAST" "$GIF"
echo "converted: $GIF"
