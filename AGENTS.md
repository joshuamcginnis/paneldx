# AGENTS.md

Guidance for AI agents (and humans) working in this repo. Read this before making changes.

## What this is

**paneldx**: versioned clinical eval packs + a thin harness (judge runner, CI regression gate,
runner adapters). Tagline: "Run the panel before you ship." It is **not** an eval framework;
it integrates with runners (promptfoo, DeepEval, Inspect) and observability tools users already have.

Work is tracked as GitHub issues (`DX-N` stories) grouped in milestones. One story per PR.
Check open issues/milestones before starting anything.

## Writing style

These rules apply to all prose in the repo: docs, READMEs, comments, commit messages, PR
bodies, and panel descriptions. The reader is a software engineer who knows some tech and
healthcare concepts but is not a domain expert. The rules follow
[avoid-ai-writing/references/patterns.md](https://github.com/conorbronsdon/avoid-ai-writing/blob/main/references/patterns.md);
check there when a case is not covered below.

**Punctuation and structure**

- No em dashes (—) or double hyphens (--) in prose. No en dashes (–) as separators. Use a
  colon, comma, period, or parentheses. Numeric ranges (30–60) are fine.
- Sentence-case headings, not title case.
- Short sentences. Plain language. One idea per sentence when it helps.
- Lists are fine when they improve scanning; do not force them. Bold one lead term per
  list item at most; no bold sprinkled through paragraphs.
- No rhetorical-question openers, no "The catch?" style hooks, no rule-of-three rhythm
  unless there are three real items.

**Words and phrases**

- No AI vocabulary: "delve," "tapestry," "landscape" (metaphor), "realm," "paradigm,"
  "robust," "comprehensive," "leverage" (verb), "pivotal," "seamless," "cutting-edge,"
  "meticulous," "showcase," "deep dive," "unpack," "holistic," "actionable," "impactful,"
  "learnings," "best practices," "synergy," "underscores," "embrace," "game-changer."
- No clarity-inflating formalisms: "utilize" (use), "in order to" (to), "due to the fact
  that" (because), "commence" (start), "ascertain" (find out), "endeavor" (try).
- No filler transitions: "Moreover," "Furthermore," "Additionally," "It's worth noting,"
  "Notably," "In conclusion," "When it comes to," "At the end of the day," "That said."
- No hollow intensifiers: "genuinely," "truly," "actually" (as emphasis), "really,"
  "quite frankly," "to be honest." State the fact.
- No hedge stacks: "could potentially," "may eventually," "might ultimately." Keep one
  qualifier when the uncertainty is real.
- No "it's not X, it's Y" reveals. State Y directly.
- No significance inflation: "plays a vital role," "marks a turning point," "a watershed
  moment." State what happened; let the reader judge.
- No trailing "-ing" significance tails: "…, underscoring its importance." Cut the tail.
- No tradeoff-free promises: "faster without sacrificing quality." Name the cost or cut.
- No moral adjectives on things: "honest output," "faithful representation." Name the
  concrete property instead.
- No vague endorsements: "worth checking out," "worth a look." Give the reason or cut.

**Chat artifacts**

- Never open with "Certainly," "Of course," "Absolutely," or similar. Never close with
  "Let me know if…" or equivalent offers.
- No corporate or marketing tone. State what the thing does.

**Accuracy**

- Accuracy is non-negotiable. Do not inflate, soften, or invent claims. If a sample size
  is tiny, say it is tiny. If a fix needs a fact you do not have, flag the gap; do not
  guess.
- Introduce project terms on first use (encounter, panel, fixture, gold set, target,
  taxonomy) so a new reader can orient.

## Repo layout

- `taxonomy.yaml`: repo-wide failure taxonomy; checks reference its entry ids
- `packages/core`: panel schema (zod → emitted JSON Schema), validation, shared types
- `packages/cli`: `paneldx` CLI: `validate`, `run`, `generate`, `cases`, `gate`
- `panels/`: versioned eval panels (content; semvered independently of the tool).
  Panels are inputs + expectations only: never run outputs, baselines, or results
- `examples/demo-target`: reference target system for local + mutation testing
- `apps/`: dashboard (deferred milestone)

## Commands

```bash
pnpm install
pnpm check          # lint:fix + format + typecheck; run before pushing
pnpm verify         # exactly what CI runs (lint, format:check, typecheck, test, validate:panels)
git config core.hooksPath .githooks   # once per clone: pre-push runs pnpm verify
pnpm test           # vitest across packages
pnpm format:check   # what CI runs (CI is check-only; autofix is local-only)
```

Dev requires Node 22.18+ (native TS execution; `.nvmrc` pins 26) and pnpm 12. CI runs Node 22/24/26.

## Conventions

- **TypeScript:** strict; `erasableSyntaxOnly`: no enums, namespaces, or parameter properties
  (Node strips types without checking them). ESM-only; relative imports include the `.ts` extension.
- **Tests:** vitest, co-located `*.test.ts`. Tests must be deterministic and free: no network,
  no live LLM calls (mock the client). Live-model smoke tests are opt-in and never run in CI.
- **Formatting/lint:** oxfmt + oxlint (oxc). Don't hand-format; run `pnpm check`.
- **Git:** branches `feat/dx-N-slug`; conventional commits (`feat:`, `fix:`, `chore:`, `docs:`);
  PR body contains `Closes #N`.
- **Dependencies:** add sparingly and justify in the PR. Postinstall scripts are blocked and
  `minimumReleaseAge` is set; do not weaken either without an issue discussion.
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
  dumb translators: no logic lives in adapters.

See `SECURITY.md` for reporting and data-handling policy.
