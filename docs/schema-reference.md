# Schema reference

Source of truth: `packages/core/src/schema.ts` (zod; JSON Schemas in `packages/core/schema/`
are emitted from it and drift-tested). Panels declare `schemaVersion`; this build supports
`0.1.0` only (`SUPPORTED_SCHEMA_VERSIONS`). All objects are strict: unknown keys are
validation errors. Ids are lowercase kebab-case (`^[a-z0-9-]+$`); versions are semver.

## taxonomy.yaml (repo root)

| Field                  | Type         | Notes                                  |
| ---------------------- | ------------ | -------------------------------------- |
| `version`              | semver       | taxonomy's own version                 |
| `entries[]`            | array, min 1 |                                        |
| `entries[].id`         | id           | referenced by checks' `taxonomy` field |
| `entries[].name`       | string       |                                        |
| `entries[].definition` | string       | one line, falsifiable                  |
| `entries[].example`    | string       | concrete failure instance              |

## panel.yaml: PanelManifest

| Field                       | Type         | Required | Notes                                            |
| --------------------------- | ------------ | -------- | ------------------------------------------------ |
| `id`                        | id           | ✓        | panel identity                                   |
| `name`                      | string       | ✓        |                                                  |
| `description`               | string       | ✓        |                                                  |
| `schemaVersion`             | semver       | ✓        | must be supported by the harness                 |
| `version`                   | semver       | ✓        | panel content version (0.1.0 pre-release)        |
| `task`                      | string       | ✓        | what the target is being asked to do             |
| `defaults`                  | object       |          | `.partial()`: both keys optional                 |
| `defaults.judgeModel`       | string       |          | model NAME hint only; endpoint/key come from env |
| `defaults.judgeTemperature` | 0..2         |          |                                                  |
| `checks[]`                  | array, min 1 | ✓        | the check library encounters subscribe to        |

### checks[]: discriminated on `type`

Common fields: `id` (id), `description` (string), `taxonomy` (id → taxonomy entry),
`defaultThreshold` (0..1; pass = normalized score ≥ threshold).

**`type: deterministic`**

| Field  | Type | Notes                                                                                                   |
| ------ | ---- | ------------------------------------------------------------------------------------------------------- |
| `kind` | enum | closed registry: `medication-not-in-chart`, `laterality-consistency`. New kinds are a core code change. |

Deterministic kinds require facts; applying one without its facts is a validation error
(`KIND_REQUIRES_FACTS` in `packages/core/src/validate.ts`):
`medication-not-in-chart` → `facts.medicationsInChart`; `laterality-consistency` →
`facts.laterality`.

**`type: llm-rubric`**

| Field        | Type         | Required | Notes                                                                                                           |
| ------------ | ------------ | -------- | --------------------------------------------------------------------------------------------------------------- |
| `prompt`     | path         | ✓        | judge prompt file, relative to the panel dir                                                                    |
| `scoreRange` | `[min, max]` |          | raw scale the judge returns; default `[0, 1]`. Normalized as `(raw − min) / (max − min)`; `min < max` enforced. |

## encounters/\<eid\>/encounter.yaml: Encounter

| Field               | Type               | Required | Notes                                                                                                                 |
| ------------------- | ------------------ | -------- | --------------------------------------------------------------------------------------------------------------------- |
| `id`                | id                 | ✓        | convention: matches the directory name (warning, not error)                                                           |
| `summary`           | string             | ✓        |                                                                                                                       |
| `labels`            | map<string,string> |          | free-form; gate slices on these. Default `{}`                                                                         |
| `inputs.transcript` | path               | ✓        | relative to the encounter dir                                                                                         |
| `inputs.fhir`       | path               |          |                                                                                                                       |
| `inputs.reference`  | path               |          | gold-standard output, used by gold-set entries                                                                        |
| `facts`             | object             |          | optional; defaults to `{}`. See below.                                                                                |
| `checks[]`          | array, min 1       | ✓        | `[{id, threshold?}]`: id must exist in the panel library; `threshold` overrides `defaultThreshold` for this encounter |
| `origin`            | enum               | ✓        | `hand-authored` \| `generated`                                                                                        |
| `reviewStatus`      | enum               | ✓        | `unreviewed` \| `author-reviewed`                                                                                     |

### facts

| Field                   | Type                           | Consumed by                               |
| ----------------------- | ------------------------------ | ----------------------------------------- |
| `medicationsInChart[]`  | string[]                       | `medication-not-in-chart`; rubric prompts |
| `laterality.structure`  | string                         | `laterality-consistency`                  |
| `laterality.documented` | `left\|right\|bilateral\|none` | "                                         |
| `laterality.presenting` | `left\|right\|bilateral\|none` | "                                         |
| `escalationTriggers[]`  | string[]                       | rubric prompts (escalation checks)        |

## gold/\<checkId\>.yaml: GoldSet

One file per rubric check; drives `paneldx calibrate` (binary classification at the check's
`defaultThreshold`). Convention: filename is `<checkId>.yaml` (a mismatch is a validation
warning). A gold set targeting a _deterministic_ check is a validation error: there is no
judge to calibrate.

| Field                       | Type         | Notes                                               |
| --------------------------- | ------------ | --------------------------------------------------- |
| `checkId`                   | id           | must match a check in the panel library             |
| `entries[]`                 | array, min 1 |                                                     |
| `entries[].id`              | id           |                                                     |
| `entries[].encounterId`     | id           | encounter the output belongs to                     |
| `entries[].output`          | path         | expected-output artifact, relative to the panel dir |
| `entries[].expectedVerdict` | `pass\|fail` | author-reviewed ground truth                        |
| `entries[].rationale`       | string       | why this verdict; the calibration flywheel's memory |

## results.jsonl (run output; never committed to panels/)

`packages/core/src/results.ts`. One run = **exactly one `run` header line, first**, followed
by one `check` line per check execution. `parseJsonl` rejects files missing the header, with
a header out of position, or with duplicate `encounterId/checkId` records. `gate` diffs two
of these files; `parseJsonl`/`toJsonl` round-trip them. Pre-rename runs recorded the target
URL as `sut`; the parser maps it to `target` so old baselines still diff.

### run header (`type: "run"`)

| Field                                                   | Type           | Notes                                                                            |
| ------------------------------------------------------- | -------------- | -------------------------------------------------------------------------------- |
| `runId`                                                 | string         | uuid; every line carries it (results stay attributable when concatenated)        |
| `panelId`, `panelVersion`                               | string         |                                                                                  |
| `target`                                                | string         | target base URL (run-record only; not repeated on check lines)                   |
| `judgeModel`                                            | string         | optional                                                                         |
| `ts`                                                    | string         | run start timestamp                                                              |
| `durationMs`                                            | number         |                                                                                  |
| `totals.encounters` / `.checks` / `.passed` / `.failed` | int            |                                                                                  |
| `totals.errors`                                         | int            | encounters whose target call errored (their checks are recorded as failed)       |
| `totals.costUsd`                                        | number \| null | judge-model cost only (target cost not tracked in v0); null when no prices/usage |

### check record (`type: "check"`)

| Field                              | Type                                  | Notes                                                                |
| ---------------------------------- | ------------------------------------- | -------------------------------------------------------------------- |
| `runId`, `panelId`, `panelVersion` | string                                |                                                                      |
| `encounterId`, `checkId`           | id                                    | unique pair per run (duplicates are a parse error)                   |
| `checkType`                        | `deterministic\|llm-rubric`           |                                                                      |
| `taxonomy`                         | id                                    | the check's taxonomy entry                                           |
| `score`                            | 0..1                                  | normalized (rubric raw scores via `scoreRange`)                      |
| `threshold`                        | 0..1                                  | effective threshold (encounter override or check default)            |
| `pass`                             | boolean                               | `score >= threshold`; computed by the runner, single source of truth |
| `detail`                           | string                                | judge rationale, or the deterministic rule's findings                |
| `labels`                           | map<string,string>                    | encounter labels; gate slices on these                               |
| `rawScore`                         | number                                | optional; the judge's unnormalized score                             |
| `judgeModel`                       | string                                | optional                                                             |
| `usage`                            | `{inputTokens, outputTokens}` \| null | optional; rubric checks only, when the endpoint reports it           |
| `costUsd`                          | number \| null                        | optional; as above                                                   |
| `ts`                               | string                                | check execution timestamp                                            |
