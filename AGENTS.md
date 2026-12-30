# AGENTS.md

Guidance for AI agents (and humans) working in this repo. Read this before making changes.

## What this is

**paneldx** — versioned clinical eval packs + a thin harness (judge runner, CI regression gate,
runner adapters). Tagline: "Run the panel before you ship." It is **not** an eval framework;
it integrates with runners (promptfoo, DeepEval, Inspect) and observability tools users already have.

Work is tracked as GitHub issues (`DX-N` stories) grouped in milestones. One story per PR.
Check open issues/milestones before starting anything.

## Repo layout

- `taxonomy.yaml` — repo-wide failure taxonomy; checks reference its entry ids
- `packages/core` — panel schema (zod → emitted JSON Schema), validation, shared types
- `packages/cli` — `paneldx` CLI: `validate`, `run`, `generate`, `cases`, `gate`
- `panels/` — versioned eval panels (content; semvered independently of the tool).
  Panels are inputs + expectations only — never run outputs, baselines, or results
- `examples/demo-sut` — reference system-under-test for local + mutation testing
- `apps/` — dashboard (deferred milestone)

## Commands

```bash
pnpm install
pnpm check          # lint:fix + format + typecheck — run before pushing
pnpm verify         # exactly what CI runs (lint, format:check, typecheck, test, validate:panels)
git config core.hooksPath .githooks   # once per clone: pre-push runs pnpm verify
pnpm test           # vitest across packages
pnpm format:check   # what CI runs (CI is check-only; autofix is local-only)
```

Dev requires Node 22.18+ (native TS execution; `.nvmrc` pins 26) and pnpm 12. CI runs Node 22/24/26.

## Conventions

- **TypeScript:** strict; `erasableSyntaxOnly` — no enums, namespaces, or parameter properties
  (Node strips types without checking them). ESM-only; relative imports include the `.ts` extension.
- **Tests:** vitest, co-located `*.test.ts`. Tests must be deterministic and free: no network,
  no live LLM calls (mock the client). Live-model smoke tests are opt-in and never run in CI.
- **Formatting/lint:** oxfmt + oxlint (oxc). Don't hand-format; run `pnpm check`.
- **Git:** branches `feat/dx-N-slug`; conventional commits (`feat:`, `fix:`, `chore:`, `docs:`);
  PR body contains `Closes #N`.
- **Dependencies:** add sparingly and justify in the PR. Postinstall scripts are blocked and
  `minimumReleaseAge` is set — do not weaken either without an issue discussion.
- **No placeholders:** do not commit empty/mostly-empty files, dirs, or templates "for later."
  Structure gets added when the first real need exists, not before.
- **Versioning (pre-1.0):** `schemaVersion` and panel `version` stay at `0.1.0`; drift is
  expected during development. Version discipline (bumps, SUPPORTED_SCHEMA_VERSIONS
  migrations) starts at the first public release.

## Definition of done (every story)

1. Issue acceptance criteria met
2. `pnpm check` and `pnpm test` green locally; CI green
3. PR references the issue and explains _why_, not just _what_

## Hard rules (never violate)

- **No PHI, ever.** Packs contain synthetic data only (Synthea-derived or LLM-generated).
  If real patient data appears anywhere, treat it as a security incident (see SECURITY.md).
- **Provider neutrality.** The repo never names a specific LLM provider in code, config, docs,
  or model strings. LLM access is always via OpenAI-compatible env config
  (`PANELDX_LLM_API_KEY`, `PANELDX_LLM_BASE_URL`, `PANELDX_LLM_MODEL`). Real keys live only in
  local, gitignored `.env`.
- **No secrets in the repo.** Ever. Check diffs before committing.
- **Schema is the contract.** Pack format changes are versioned and documented; adapters stay
  dumb translators — no logic lives in adapters.

See `SECURITY.md` for reporting and data-handling policy.
