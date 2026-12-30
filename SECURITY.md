# Security Policy

## Reporting a vulnerability

Use **GitHub private vulnerability reporting** (Security tab → "Report a vulnerability").
Do not open public issues for security reports.

## Data policy (PHI)

paneldx eval packs contain **synthetic data only** — Synthea-derived or LLM-generated patients,
transcripts, and charts. Real protected health information (PHI) must never be committed.

If you find anything resembling real patient data in this repo, report it immediately via
private vulnerability reporting; it will be treated as an incident (removal + history purge).

## Secrets and local configuration

- API keys and endpoints live only in local `.env` files (gitignored). See `.env.example`
  for the variable names — values are never committed.
- The tool is provider-neutral: LLM access is configured via OpenAI-compatible environment
  variables. No provider credentials are required to run the test suite; tests use mocks.

## Supply chain

- Dependency postinstall scripts are blocked by default (`pnpm-workspace.yaml`).
- `minimumReleaseAge` delays adoption of freshly published package versions.
- New dependencies require justification in their PR.

### CI / GitHub Actions

The CI threat model assumes an action (even a pinned one) may be compromised:

- **Only GitHub-owned actions run** (`actions/checkout`, `actions/setup-node`), pinned to
  full commit SHAs; the repo requires SHA pinning and allowlists action sources. pnpm is
  installed via `npm install -g pnpm@<exact> --ignore-scripts` — no third-party action code.
- **`GITHUB_TOKEN` is read-only** and cannot approve PRs: a compromised action cannot write
  the repo, merge, or self-approve.
- **No secrets exist in CI** (no LLM keys — live LLM calls are local-only by policy), so
  there is nothing to exfiltrate; the source is public anyway.
- **Merges require code-owner review** (CODEOWNERS), so CI lying about test results cannot
  land code by itself.
- Fork PRs from external contributors require manual approval before any workflow runs.

Residual risk: a compromised GitHub-owned action could falsify CI results or waste runner
minutes; it cannot exfiltrate secrets (none), publish artifacts (CI publishes nothing), or
merge code (human review gate).

## Threat model: judge prompts and prompt injection

When you eval your own system, its output is interpolated into judge prompts.
Judge prompts wrap evaluated content in explicit data tags (`<generated-note>`, …)
with ignore-instructions lines, and judge output is schema-constrained to
`{score, rationale}` with no tool access — but **judge prompts are not fully
injection-hardened in v0**. A hostile SUT could attempt to inflate its own scores.
Mitigations by design: deterministic checks (no LLM) for the highest-stakes
assertions, `origin`/`reviewStatus` provenance on panel content, and temperature 0.
Do not run panels against untrusted systems and trust the scores blindly; treat
rubric scores as one signal alongside deterministic checks and human review.
