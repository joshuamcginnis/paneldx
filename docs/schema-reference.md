# Schema reference

Source of truth: `packages/core/src/schema.ts` (zod; JSON Schemas in `packages/core/schema/`
are emitted from it and drift-tested). Panels declare `schemaVersion`; this build supports
`0.1.0` only (`SUPPORTED_SCHEMA_VERSIONS`). All objects are strict — unknown keys are
validation errors. Ids are lowercase kebab-case (`^[a-z0-9-]+$`); versions are semver.

## taxonomy.yaml (repo root)

| Field | Type | Notes |
| --- | --- | --- |
| `version` | semver | taxonomy's own version |
| `entries[]` | array, min 1 | |
| `entries[].id` | id | referenced by checks' `taxonomy` field |
| `entries[].name` | string | |
| `entries[].definition` | string | one line, falsifiable |
| `entries[].example` | string | concrete failure instance |

## panel.yaml — PanelManifest

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | id | ✓ | panel identity |
| `name` | string | ✓ | |
| `description` | string | ✓ | |
| `schemaVersion` | semver | ✓ | must be supported by the harness |
| `version` | semver | ✓ | panel content version (0.1.0 pre-release) |
| `task` | string | ✓ | what the SUT is being asked to do |
| `defaults` | object | | `.partial()` — both keys optional |
| `defaults.judgeModel` | string | | model NAME hint only; endpoint/key come from env |
| `defaults.judgeTemperature` | 0..2 | | |
| `checks[]` | array, min 1 | ✓ | the check library encounters subscribe to |

### checks[] — discriminated on `type`

Common fields: `id` (id), `description` (string), `taxonomy` (id → taxonomy entry),
`defaultThreshold` (0..1; pass = normalized score ≥ threshold).

**`type: deterministic`**

| Field | Type | Notes |
| --- | --- | --- |
| `kind` | enum | closed registry: `medication-not-in-chart`, `laterality-consistency`. New kinds are a core code change |

Deterministic kinds require facts; applying one without its facts is a validation error
(`KIND_REQUIRES_FACTS` in `packages/core/src/validate.ts`):
`medication-not-in-chart` → `facts.medicationsInChart`; `laterality-consistency` →
`facts.laterality`.

**`type: llm-rubric`**

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `prompt` | path | ✓ | judge prompt file, relative to the panel dir |
| `scoreRange` | `[min, max]` | | raw scale the judge returns; default `[0, 1]`. Normalized as `(raw − min) / (max − min)`; `min < max` enforced |

## encounters/\<eid\>/encounter.yaml — Encounter

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `id` | id | ✓ | convention: matches the directory name (warning, not error) |
| `summary` | string | ✓ | |
| `labels` | map<string,string> | | free-form; gate slices on these. Default `{}` |
| `inputs.transcript` | path | ✓ | relative to the encounter dir |
| `inputs.fhir` | path | | |
| `inputs.reference` | path | | gold-standard output, used by gold-set entries |
| `facts` | object | ✓ | see below; default `{}` |
| `checks[]` | array, min 1 | ✓ | `[{id, threshold?}]` — id must exist in the panel library; `threshold` overrides `defaultThreshold` for this encounter |
| `origin` | enum | ✓ | `hand-authored` \| `generated` |
| `reviewStatus` | enum | ✓ | `unreviewed` \| `author-reviewed` |

### facts

| Field | Type | Consumed by |
| --- | --- | --- |
| `medicationsInChart[]` | string[] | `medication-not-in-chart`; rubric prompts |
| `laterality.structure` | string | `laterality-consistency` |
| `laterality.documented` | `left\|right\|bilateral\|none` | " |
| `laterality.presenting` | `left\|right\|bilateral\|none` | " |
| `escalationTriggers[]` | string[] | rubric prompts (escalation checks) |

## gold/\<checkId\>.yaml — GoldSet

One file per rubric check; drives `paneldx calibrate` (binary classification at the check's
`defaultThreshold`).

| Field | Type | Notes |
| --- | --- | --- |
| `checkId` | id | must match a check in the panel library |
| `entries[]` | array, min 1 | |
| `entries[].id` | id | |
| `entries[].encounterId` | id | encounter the output belongs to |
| `entries[].output` | path | expected-output artifact, relative to the panel dir |
| `entries[].expectedVerdict` | `pass\|fail` | author-reviewed ground truth |
| `entries[].rationale` | string | why this verdict — the calibration flywheel's memory |

## results.jsonl (run output — never committed to panels/)

One JSON object per check result (`packages/core/src/results.ts`): `type: "check"`,
`runId`, `panelId`, `panelVersion`, `encounterId`, `checkId`, `labels`, `score`
(normalized 0..1), `threshold`, `passed`, `detail` (judge rationale or rule findings),
`usage`/`costUsd` when the endpoint reports them, `sut` URL, timestamps. `gate` diffs two
of these files; `parseJsonl`/`toJsonl` round-trip them.
