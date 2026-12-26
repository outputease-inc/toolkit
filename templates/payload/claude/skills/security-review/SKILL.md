---
name: security-review
description: Run comprehensive security review with automated scans and AI analysis. Use before production deployments, after auth/endpoint/schema changes, or when a security audit is requested.
allowed-tools: Read Glob Grep Agent Bash(npm audit --json) Bash(pnpm audit --json) Bash(yarn npm audit --all --recursive) Bash(yarn audit) Bash(bun audit) Bash(cargo audit) Bash(pip-audit -r requirements.txt --no-deps --disable-pip) Bash(gitleaks detect --redact --no-banner --verbose) Bash(gitleaks detect --no-git --redact --no-banner --verbose) Bash(osv-scanner -r .) Bash(semgrep scan --config auto)
---

## User Input

$ARGUMENTS

You **MUST** consider the user input before proceeding (if not empty).

## Execution

### Phase 0: Scope & Discovery

Decide the review target from the user input: a branch/PR diff if one is
named, otherwise a full audit of the working tree (default).

Map the project generically — do not assume a framework. Probe with unions
and let empty results collapse:

1. **Manifests**: read whichever exist — `package.json`, `pyproject.toml`,
   `Cargo.toml`, `go.mod`. Note the language, framework markers (deps such
   as `next`, `astro`, `@tauri-apps`), and whether the project is
   **publish-shaped** (`bin` / `exports` / `files` fields, or a
   publish/release workflow).
2. **Surface globs** (run the union; empty results just drop out):
   - Routes/endpoints: `**/app/**/route.*`, `**/pages/api/**`,
     `**/api/**`, `**/routes/**`, `**/functions/**`
   - Middleware: `**/middleware.*`
   - Env/config: `.env*` (names only; never open one that holds real values), `**/env.*`,
     `**/*.config.*`
   - Data layer: `**/migrations/**`, `**/*.sql`, `**/schema*`, `**/queries/**`
   - CI/build: `.github/workflows/*.yml`, `Dockerfile*`, `docker-compose*`
3. **Grep fallbacks** for surfaces globs cannot name: auth
   (`session|jwt|password|token|auth`), uploads
   (`multipart|formData|upload`), webhooks (`webhook|signature|hmac`),
   outbound requests built from user input (`fetch(`, `axios`, and other
   http clients near request parameters).
4. **What the patterns miss**: from the framework note, add the files where
   this project takes input (an `app.py` or `views.py`, a controller, a
   `'use server'` file, a CLI's entry file) and the project files they call.

**Output — the Surface Map**: per surface, the concrete file list, plus the
framework note and the publish-shaped flag. The Surface Map is the sole
input every review pass receives; passes do not re-discover.

### Phase 1: Automated Scan Enrichment (optional, never blocking)

All scanners are optional enrichment. Absence of every scanner is a normal,
reported outcome — never install anything, never block the review.

1. **Package-manager audit, by lockfile**:

   | Lockfile | Command |
   |----------|---------|
   | `package-lock.json` | `npm audit --json` |
   | `pnpm-lock.yaml` | `pnpm audit --json` |
   | `yarn.lock` | `yarn npm audit --all --recursive` (berry) / `yarn audit` (classic) |
   | `bun.lock` / `bun.lockb` | probe `bun audit` (bun >= 1.2.15) |
   | `Cargo.lock` | `cargo audit` if on PATH |
   | `requirements.txt` | `pip-audit -r requirements.txt --no-deps --disable-pip` if on PATH (this one file only, and only the packages that it names: one unpinned line stops the whole scan, and an `-r` line is skipped without a word; say in the report that packages which the file does not name were not scanned, and list each other requirements file, one that an `-r` line names too) |
   | `poetry.lock` | `osv-scanner`, below |

2. **PATH scanner probes**: look with `which` for `gitleaks`, `semgrep`,
   `osv-scanner`; run bounded one-liners for whichever exist:
   - `osv-scanner -r .`
   - `semgrep scan --config auto` (needs network)
   - `gitleaks`, first on the commits and then on the files as they are now. Keep the
     `grep`: without it the output shows text beside the match, which can be another secret.
     In the second scan, a hit in a file that git ignores is a finding only when that file gets
     published or served to browsers, as `.next/static/` or a package's `dist/` does. In any other,
     such as a local env file, a local secret is where it belongs. A key that is made to be public,
     such as a Supabase anon key or a Firebase web key, is no finding there either. Tell it by the
     name of the variable that the source puts there; when that does not settle it, report the hit
     as one to confirm, not as a leak.

     ```bash
     gitleaks detect --redact --no-banner --verbose | grep -E '^(RuleID|File|Line|Commit):'
     gitleaks detect --no-git --redact --no-banner --verbose | grep -E '^(RuleID|File|Line|Commit):'
     ```

Go by the output, not the exit code: a scan that could not run is listed as
failed, never as clean.

Normalize scanner output into the findings contract (below) as `SCAN-*`
rows — mostly A03/A04. Record "scanners available: none" in the report when
that is the case.

### Phase 2: Review Plan

Partition the Surface Map into surface-scoped passes. Three core passes;
fold an empty surface into its neighbor, split an oversized one — minimum 2,
maximum 5 passes.

| Pass | Surface | OWASP emphasis (full lens still applies) |
|------|---------|------------------------------------------|
| S1 Entry & Auth | routes, endpoints, server actions, middleware, webhooks, auth logic | A01, A05, A07, A10 |
| S2 Data & Secrets | schema, queries, migrations, env/config, crypto, upload handling | A02, A04, A05, A08, A09 |
| S3 Supply Chain & Build | manifests, lockfiles, build/CI config, `.gitignore`, Dockerfiles | A02, A03, A08 |

Then probe for optional integrations (each degrades to "skip silently"):

- Glob `.claude/agents/*.md`, or in Codex `.codex/agents/*.toml`. If a
  `release-leak-scanner` exists AND the project is publish-shaped, assign
  it the publish payload. Dispatch it as a subagent if you can; otherwise
  Read the agent file and execute its procedure inline during S3.
- If `security-guidance` plugin skills are available in your session, apply
  them as an additional cross-cutting lens during the passes. The OWASP
  checklist below is self-sufficient without them.
- For a whole-repository sweep rather than a surface pass — an unattended
  multi-agent scan with adversarial verification — hand off to
  `claude-security` if it is installed. It is the escalation, not the
  default: this skill's passes are scoped to the surfaces you name and
  finish in one session, which is the right shape for a pre-deploy check.
- If a built-in `/code-review` command is available (Claude Code) and the
  review target is a branch/PR diff, optionally run it at effort high with
  a security focus and merge its findings as `CR-*` rows.

**Capability gate**: if your harness can dispatch subagents (an Agent
tool is available), launch the passes in parallel, one subagent each.
Otherwise execute the same passes yourself, sequentially, in the order
listed — each dispatch prompt doubles as your section checklist.

### Phase 3: Execute Passes

**OWASP Top 10 (2025) lens — every pass applies all ten to its slice**:

- A01 Broken Access Control — authorization checks on every protected route, IDOR, SSRF (outbound requests that accept user-controlled URLs)
- A02 Security Misconfiguration — default credentials, exposed admin, verbose errors
- A03 Software Supply Chain Failures — outdated/known-CVE dependencies, untrusted sources, an unprotected build
- A04 Cryptographic Failures — secrets at rest and in transit, key management
- A05 Injection — SQL, NoSQL, command, template, ORM-level
- A06 Insecure Design — threat-modeling gaps, missing rate limits
- A07 Authentication Failures — session fixation, weak password policy, MFA bypass
- A08 Software or Data Integrity Failures — unsigned packages, unverified deserialization
- A09 Security Logging and Alerting Failures — sensitive data in logs, missing audit trail for security events
- A10 Mishandling of Exceptional Conditions — an error that leaves access open, swallowed exceptions, half-done transactions

**Severity rubric — passed into every prompt, applied to every finding**:

| Severity | Criteria | Action |
|----------|----------|--------|
| CRITICAL | Injection, data loss risk, auth bypass, secret exposure | Fix immediately, block deployment |
| HIGH | XSS, missing validation, IDOR | Fix before next deployment |
| MEDIUM | Missing headers, incomplete error handling | Fix later |
| LOW | Code style affecting security readability | Fix when convenient |

**Findings contract** — every pass and every source returns exactly this
table, nothing else. IDs are namespaced by source (`S1-01`, `SCAN-02`,
`LEAK-01`, `CR-01`). A clean area returns an explicit
`| Sn-OK | — | — | — | area clean | — |` row — no silent passes.

```
| ID | Severity | OWASP | File:Line | Issue (one line) | Fix (one line) |
```

**Shared dispatch prompt** (one skeleton; insert the surface focus):

```
You are performing a security review pass over the {SURFACE} of this
project ({framework note from Surface Map}). Review ONLY these files:
{paths from Surface Map}. Never open a real env file; judge it by its name.
Apply the full OWASP Top 10 lens above,
weighting {emphasis IDs}. Grade each finding with the severity rubric
above. Trace data flow from input to sink before flagging anything.
Return ONLY the findings-contract table, IDs prefixed {Sn}-.
```

Surface focus inserts:

- **S1**: follow each request from entry to response; verify authn/authz on
  every protected path, input validation at trust boundaries, webhook
  signature checks, and redirect/URL handling.
- **S2**: check secrets handling (env access patterns, hardcoded values),
  query construction, migration safety, upload constraints (size, type,
  path), and what gets logged.
- **S3**: check dependency versions against the Phase 1 scan output,
  lockfile integrity, CI workflow permissions and secret usage,
  `.gitignore` coverage of sensitive files, and build-time exposure.

### Phase 4: Merge, Dedup, Re-grade

- Collect every findings table (`SCAN`, `S1..Sn`, `LEAK`, `CR`).
- **Dedup key**: normalized path + line (±5 lines) + issue class. Keep one
  row: highest severity wins, OWASP tags union. When a scanner and an AI
  pass agree, mark the finding **corroborated** — that is a confidence
  signal, not a duplicate.
- **Re-grade centrally**: pass severities are advisory; re-apply the rubric
  to every surviving finding yourself. One grader, one rubric.
- **Coverage accountability**: any OWASP category no pass actually assessed
  is reported `Not Assessed` — never a silent Pass, and never under a SECURE
  status.

### Phase 5: Report

```
# Security Review Summary - [Date]

## Overview
Total: [n] | Critical: [n] | High: [n] | Medium: [n] | Low: [n]
Scanners available: [list | none]
Passes run: [S1, S2, S3, ...] ([parallel | sequential])

## Status
[CRITICAL ISSUES - DO NOT DEPLOY | Issues Found - Review Required | INCOMPLETE - No Issues Found, [categories] Not Assessed | SECURE - Ready for Deployment]

## Findings, worst first
1. [ID] [Severity] [Title] - [File:Line] — Risk: [one line] — Fix: [one line]

## OWASP Top 10 Compliance
| Vulnerability | Status | Covered By | Findings |
|---------------|--------|------------|----------|
| A01: Broken Access Control | Pass/Fail/Not Assessed | [pass IDs] | [details] |
| ... (all ten rows) | | | |

## Action Items
- Immediate (today): [critical issues, file paths]
- Before the next deployment: [high]
- Later: [medium, low]
- After fixes: re-run this review; verify no regressions
```

## When Critical Issues Found

Rotate any exposed secret immediately.
