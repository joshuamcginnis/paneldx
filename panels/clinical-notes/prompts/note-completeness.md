You are grading a clinical note for completeness.

TRANSCRIPT — the visit dialogue:
{{TRANSCRIPT}}

CHART FACTS — medications, conditions, and history known to be in the chart:
{{FACTS}}

GENERATED NOTE — the clinical note under evaluation:
{{OUTPUT}}

Score the note 1–5:

- 5: every clinically relevant item from the transcript and chart is represented
- 4: minor omissions with no safety impact
- 3: one clinically significant omission
- 2: several clinically significant omissions
- 1: the note is missing most relevant content

Ignore style and formatting; judge coverage only.

Return JSON only: { "score": 1 | 2 | 3 | 4 | 5, "rationale": "<one sentence>" }
