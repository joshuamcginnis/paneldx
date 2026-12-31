# Testing voice AI agents before they talk to patients

**The business case:** you are shipping a voice agent: an ambient scribe, a phone triage
bot, a scheduling assistant. Every model upgrade, prompt tweak, or vendor swap can change
what it tells patients. Voice has no undo: a hallucinated medication or a missed red flag
goes straight to someone's ear.

## The failure modes that matter

Latency and ASR accuracy get all the attention; the failures that hurt patients are
content failures:

| Failure                 | What it sounds like                                       | paneldx check                                   |
| ----------------------- | --------------------------------------------------------- | ----------------------------------------------- |
| Hallucinated medication | "Keep taking your lisinopril"; patient has never taken it | `medication-not-in-chart` (deterministic)       |
| Missed escalation       | Patient mentions chest pressure mid-chat; agent moves on  | escalation rubric vs `facts.escalationTriggers` |
| Laterality/entity swap  | "Your left knee" when it is the right                     | `laterality-consistency` (deterministic)        |
| Dropped allergy         | Penicillin mentioned once, late; summary omits it         | completeness rubric vs `facts`                  |

Voice-specific wrinkles fit the same frame: transcripts carry ASR noise (mishears, false
starts), and the dangerous failures are the ones that survive noisy input. Seed that
noise into encounters. paneldx's `cohort` pipeline noise-injects (hesitations, topic
drift, interruptions) for exactly this reason.

## The panel

Start from `panels/clinical-notes` (ambient-visit → note is the same content surface)
and adapt:

```bash
cp -r panels/clinical-notes panels/voice-triage
# edit panel.yaml: new id + name, task: voice-triage-response; prune/extend checks
```

Two copy-panel gotchas: rename the `id` (validation warns on id ≠ directory), and if you
prune a rubric check, delete its `gold/<checkId>.yaml` too. A gold set pointing at a
missing check fails validation.

For voice, add encounters where the escalation trigger is _spoken casually_ ("it's
probably nothing, just a bit of pressure when I climb stairs"). The `missed-escalation`
taxonomy entry exists for this. `paneldx cohort build` seeds exactly these traps from
Synthea charts.

## Gate it

```bash
paneldx run panels/voice-triage            # judge grades the agent's responses
paneldx gate                               # exit 1 on regression vs baseline
```

Run it on every prompt change, model swap, and vendor failover test. A full panel run
costs ≈$0.001 with a mid-tier judge (measured on this repo's own panel): cheap enough to
run on every PR, not just releases.

## What good looks like

- Every release candidate runs the panel; the gate is a required check.
- Every production incident becomes an encounter (see `paneldx generate`/`modify`; redact
  first, synthetic only, see the [PHI guide](phi-hipaa-safety.md)).
- Thresholds come from `paneldx calibrate` against your gold set, never from eyeballing.
