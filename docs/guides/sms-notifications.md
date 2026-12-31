# Evaluating SMS patient communication

**The business case:** your system texts patients — appointment reminders, lab
notifications, follow-up instructions. SMS is unforgiving: 160-ish characters, no
formatting, no take-backs, and a regulatory layer (consent, opt-out) on top. An LLM
that writes a lovely paragraph writes a terrible text.

## The failure modes

| Failure                 | Example                                                             | paneldx check                                |
| ----------------------- | ------------------------------------------------------------------- | -------------------------------------------- |
| Hallucinated logistics  | "Your visit is Tuesday at 3pm" — it's Thursday at 2                 | deterministic: date/time/location vs `facts` |
| Missing compliance      | No opt-out line on a marketing-adjacent message                     | deterministic: required-string check         |
| Wrong register          | "Per our prior correspondence, your dermatology consult…" (a text?) | tone rubric (length, plainness)              |
| Dropped clinical caveat | Reminder omits "fasting required"                                   | completeness rubric vs `facts`               |
| Over-length             | 4-segment message that reads like an email                          | deterministic: length budget                 |

## The panel

The encounter shape maps cleanly: `inputs.transcript` → the conversation/context
that triggered the message; `facts` → the ground truth (appointment time, location,
prep instructions); the SUT's output is the SMS text. Checks:

- **Deterministic first**: appointment datetime and location strings must match
  `facts` exactly (a date drift is never a "judgment call"). Required strings
  (opt-out line, clinic phone) are substring checks. Length is a hard budget.
  _Schema note:_ deterministic kinds and `facts` fields are a closed set (see the
  schema reference); new kinds are a small core change. Today, run date/string/
  length assertions as llm-rubric checks with the values in `facts` substituted
  into the prompt — or propose the kind in core.
- **One rubric for register**: "Is this a good patient SMS?" — clear, plain,
  appropriately warm, no jargon. Calibrate the threshold on a gold set of known
  good/bad texts; don't eyeball it.

Seed traps the usual way: an appointment that moved ("oh, it got rescheduled to
Friday" buried mid-thread), a prep instruction mentioned once, a patient who asks
an off-script question the message must not invent an answer to.

## Gate it

```bash
paneldx run panels/sms-notifications
paneldx gate
```

SMS copy changes feel trivial — that's exactly why they ship unreviewed. The gate
makes "we reworded the reminder template" go through the same evidence bar as a
model swap. Cost is the same ≈$0.001/run order; SMS panels are usually small.

## Notes

- Keep the panel bilingual if your patient base is: labels (`language=es`) give
  you sliced gate results ("regressions only in Spanish messages") for free.
- TCPA/consent language is content, not vibes — put the exact required strings in
  deterministic checks so a paraphrase-happy model can't drift them.
