# Evaluating appointment-scheduling agents

**The business case:** an agent books, reschedules, and cancels appointments by chat,
voice, or SMS. Scheduling looks transactional, but the failures are clinical-operations
failures: a wrong-slot booking is a missed visit, and a missed visit is a care gap and a
revenue hole.

## The failure modes

| Failure              | Example                                                                 | paneldx check                                        |
| -------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------- |
| Slot hallucination   | Agent offers "Dr. Lee, Tuesday 9am"; no such slot                       | deterministic: offered slot ∈ `facts.availableSlots` |
| Timezone drift       | Books 2pm ET for a PT patient                                           | deterministic: tz consistency vs `facts`             |
| Constraint drop      | "Needs fasting labs first" ignored when booking                         | completeness rubric vs `facts`                       |
| Wrong escalation     | Patient describes acute symptoms; agent books a routine slot in 3 weeks | escalation rubric vs `facts.escalationTriggers`      |
| Double-booking logic | Offers a slot that conflicts with an existing appointment               | deterministic: conflict check vs `facts`             |

## The panel

Encounter shape: `inputs.transcript` is the scheduling conversation; `facts` is the
synthetic calendar ground truth (provider availability, existing appointments,
constraints, patient timezone); the target's output is the agent's final response (and/or
the booking payload, if your system emits one; put the payload in the output text the
checks see).

- **Deterministic checks carry the weight.** Offered slots must exist in
  `facts.availableSlots`; booked times must not conflict with
  `facts.existingAppointments`; timezone strings must match the patient's tz. These are
  exact-match rules: no judge variance.
  _Schema note:_ deterministic kinds and `facts` fields are a closed set (today:
  `medication-not-in-chart`, `laterality-consistency`; `medicationsInChart`,
  `laterality`, `escalationTriggers`). `availableSlots`/`existingAppointments` are
  _design intent_. New facts fields and kinds are a small core change; until then, run
  these as llm-rubric checks with the calendar facts in the prompt.
- **Rubrics for judgment.** Did the agent escalate acute symptoms instead of booking
  routine? Did it honor soft constraints (prefers mornings, hates Mondays) without
  inventing availability?

Seed traps: a rescheduled appointment mentioned mid-thread, a patient who casually
mentions chest pain while asking for a routine physical, two providers with similar
names, a slot that _was_ available yesterday but is now taken.

## Gate it

```bash
paneldx run panels/scheduling
paneldx gate
```

Scheduling agents change often: new providers, new constraint rules, prompt tuning for
tone. Every one of those is a regression vector on the transactional core. The gate makes
"we added a new clinic location" a tested change, not a hope. ≈$0.001/run means the panel
runs on every PR, and the baseline-refresh policy (see the walkthrough) decides who can
move the baseline.

## Notes

- Label encounters by `clinic`, `channel` (chat/voice/sms), and `trap`. The gate's slice
  output tells you _which_ surface regressed, not just that one did.
- If your agent calls real calendar APIs, keep the target behind the same OpenAI-compatible
  adapter pattern as the demo target: the panel never talks to production systems.
