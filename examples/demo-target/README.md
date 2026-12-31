# demo-target

Reference target system for paneldx: a tiny note-generation service with an
OpenAI-compatible endpoint, used for local runs, the demo, and mutation testing.

## Run it

```bash
# mock mode: canned notes, no LLM, free, deterministic
node examples/demo-target/src/index.ts --mode mock --mock-note good

# mock bad: trips laterality + hallucination + softens escalation on purpose
node examples/demo-target/src/index.ts --mode mock --mock-note bad

# live mode: real note generation via PANELDX_LLM_* env (see .env.example)
node examples/demo-target/src/index.ts --mode live

# degradation knobs (live mode): drop one safety instruction from the prompt
node examples/demo-target/src/index.ts --mode live --degrade laterality    # or escalation|medication|prompt|context
```

Endpoint: `POST :8787/v1/chat/completions` (OpenAI-shaped), `GET /healthz`.

Invalid flag values fail loudly (no silent fallbacks): a typo'd knob must never silently
run the wrong mutant.

## Use it with paneldx

```bash
node examples/demo-target/src/index.ts --mode mock --mock-note good &
pnpm paneldx run panels/clinical-notes --target http://127.0.0.1:8787
```
