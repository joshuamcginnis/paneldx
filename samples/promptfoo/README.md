# promptfoo

paneldx has a real emitter for promptfoo. `emit` translates a panel into a runner-native
config: prompts, an HTTP provider matching the target contract, tests with label vars, and
llm-rubric checks as promptfoo `llm-rubric` asserts carrying the panel's judge prompt and
threshold. **Deterministic checks are harness-only.** promptfoo cannot express "verify
against the encounter's facts"; the generated config lists them in a trailing note and
you run them via `paneldx run`/`gate`.

```bash
paneldx emit promptfoo panels/clinical-notes
# → .paneldx/promptfooconfig.yaml (generated; do not edit by hand)

promptfoo eval -c .paneldx/promptfooconfig.yaml --grader <your-grading-provider>
```

## What the generated config looks like (excerpt)

```yaml
description: clinical-notes v0.1.0; emitted by paneldx; do not edit by hand
prompts:
  - "{{TRANSCRIPT}}"
providers:
  - id: http
    config:
      url: '{{ env.TARGET_URL | default("http://127.0.0.1:8787") }}/v1/chat/completions'
      method: POST
      body:
        model: paneldx-target
        messages:
          - role: user
            content: |-
              VISIT TRANSCRIPT:
              {{TRANSCRIPT}}

              PATIENT CHART (FHIR):
              {{CHART}}
      transformResponse: json.choices[0].message.content
tests:
  - description: ortho-0001 [specialty=orthopedics, language=en, input_length=medium]
    vars:
      specialty: orthopedics
      encounterId: ortho-0001
      TRANSCRIPT: … # inlined encounter content
      CHART: …
    assert:
      - type: llm-rubric
        value: > # the panel's judge prompt, with facts substituted
        metric: omission.note-completeness
        threshold: 0.75
```

The full file inlines every encounter's transcript + chart (~32k lines for
clinical-notes). Regenerate it; do not commit it.

## Boundaries (by design)

- **The emitter is a dumb translator.** No logic lives in adapters; the panel schema is
  the contract. If a concept does not translate, `emit` says so rather than guessing.
- **Judge config stays in env.** The grader is your promptfoo provider choice; paneldx
  never names one.
- **The gate stays paneldx's.** promptfoo runs the evals; regression gating (baseline
  diff, slice analysis) is `paneldx gate` on `results.jsonl`. Use promptfoo for its
  matrix/viewer strengths, paneldx for versioned content + CI.
