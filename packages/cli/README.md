# @paneldx/cli

`paneldx` — versioned clinical eval panels + a thin harness. **Run the panel before you ship.**

```bash
paneldx validate panels/clinical-notes          # schema + cross-references
paneldx run panels/clinical-notes --dry-run     # execution plan, no LLM calls
paneldx run panels/clinical-notes --sut <url>   # live run → results.jsonl
paneldx gate --baseline b.jsonl --candidate c.jsonl   # exit 1 on regression
```

Commands: `validate`, `run`, `calibrate`, `gate`, `mutate`, `generate`, `modify`, `emit`,
`cohort`. Judge model comes from env (`PANELDX_LLM_API_KEY` / `PANELDX_LLM_BASE_URL` /
`PANELDX_LLM_MODEL`), never from panel content.

Docs, panels, and source: <https://github.com/joshuamcginnis/paneldx>

License: Apache-2.0. Synthetic data only — no PHI, ever.
