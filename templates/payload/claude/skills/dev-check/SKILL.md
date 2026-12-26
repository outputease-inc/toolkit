---
name: dev-check
description: Fast pre-commit validation (typecheck, lint, tests, the project's verify script for its other CI guards, and a secret quick-scan), so a green run means CI should go green. Use before committing or claiming work complete — the evidence step of superpowers:verification-before-completion when that plugin is installed.
allowed-tools: Read Glob Grep Bash(git status *) Bash(git diff --cached --name-only --text --no-textconv --relative= --diff-filter=d -G "^[Ss][Kk]-[A-Za-z0-9_-]{20}|[^A-Za-z0-9][Ss][Kk]-[A-Za-z0-9_-]{20}|[RrSs][Kk]_[Ll][Ii][Vv][Ee]_[A-Za-z0-9]{16}|[Aa][Pp][Ii]_[Kk][Ee][Yy][[:space:]]+=|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[^[:space:]]|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy][[:space:]]+=|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|-{5}[Bb][Ee][Gg][Ii][Nn][A-Za-z ]+[Pp][Rr][Ii][Vv][Aa][Tt][Ee] [Kk][Ee][Yy]-{5}") Bash(git diff --name-only --text --no-textconv --relative= --diff-filter=d -G "^[Ss][Kk]-[A-Za-z0-9_-]{20}|[^A-Za-z0-9][Ss][Kk]-[A-Za-z0-9_-]{20}|[RrSs][Kk]_[Ll][Ii][Vv][Ee]_[A-Za-z0-9]{16}|[Aa][Pp][Ii]_[Kk][Ee][Yy][[:space:]]+=|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[^[:space:]]|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy][[:space:]]+=|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|-{5}[Bb][Ee][Gg][Ii][Nn][A-Za-z ]+[Pp][Rr][Ii][Vv][Aa][Tt][Ee] [Kk][Ee][Yy]-{5}") Bash(xargs -0 grep *) Bash(bun run typecheck) Bash(bun run check) Bash(bun run lint) Bash(bun run verify) Bash(bun run test *) Bash(npm run typecheck) Bash(npm run check) Bash(npm run lint) Bash(npm run verify) Bash(npm run test *) Bash(pnpm run typecheck) Bash(pnpm run check) Bash(pnpm run lint) Bash(pnpm run verify) Bash(pnpm run test *) Bash(yarn typecheck) Bash(yarn run check) Bash(yarn lint) Bash(yarn verify) Bash(yarn test *)
---

## User Input

$ARGUMENTS

You **MUST** consider the user input before proceeding (if not empty).

## Goal

Answer one question fast: **would CI go green on this tree?** Run the project's typecheck,
lint and tests, then every other guard its CI runs that the project exposes as a `verify`
script, then a quick secret scan. Report what ran, what failed, and what no local run covers.
A project may also declare checks as commands in `.outputease-workflow/config.json`; they run
after the scripts.

A check only counts if the project defines it. This skill never invents a script, never
assumes a package manager, and never reports a check it did not run as passing.

**NOT for**: Full PR preparation or deployment validation (use `/security-review` instead)

## Execution

### 1. Header

```
===================================================================
  DEV CHECK (Fast Feedback)
  Date: [YYYY-MM-DD]
  Branch: [current-branch]
===================================================================
```

### 2. Resolve the Project's Root and Commands

**The repository root, once.** Every step below runs against it, whatever directory the session
is in, and no step changes the session's directory: a `cd` in one Bash call carries into every
later call. So a script gets the root through the package manager's own directory flag, and the
scans in step 4 cover the whole repository from any directory in it (a declared check names no
root; step 3 says how it runs from the root). Resolve it here, for every option (a `sec`-only
run needs it too):

```bash
git rev-parse --show-toplevel
```

Take the absolute path it prints as `<root>`, and put it, quoted, wherever `<root>` appears
below. **If it prints nothing, stop and report `root not resolved`.** If it fails because the
project is not a git repository, `<root>` is the absolute path of the session's directory; run
the checks against it, and report the security scan as `did not run: not a git repository`,
since every scan reads git.

**When the session's directory is `<root>`, name no root.** Take the last column of the
package-manager table below as `<run>`.

When `<root>/package.json` exists, read its `scripts` and `packageManager` fields: step 3 runs
its check scripts. When it does not exist, the project has no package manifest: there is no
`<pm>`, no `<run>`, and no script to run, so skip the lockfile listing and the two tables below,
and go on to **Declared checks**.

With a manifest, list the lockfiles:

```bash
ls "<root>/bun.lock" "<root>/bun.lockb" "<root>/pnpm-lock.yaml" "<root>/yarn.lock" "<root>/package-lock.json" 2>/dev/null || true
```

**Package manager (`<pm>`)**, from the lockfile, and **`<run>`**, the command that runs one of
its scripts in `<root>` without changing the session's directory:

| Lockfile | `<pm>` | `<run>` | In `<root>` itself |
|----------|--------|---------|--------------------|
| `bun.lock` / `bun.lockb` | `bun` | `bun run --cwd "<root>"` | `bun run` |
| `pnpm-lock.yaml` | `pnpm` | `pnpm --dir "<root>" run` | `pnpm run` |
| `yarn.lock` | `yarn` | `yarn --cwd "<root>" run` | `yarn` |
| `package-lock.json` | `npm` | `npm --prefix "<root>" run` | `npm run` |

In `<root>` itself `check` is still `yarn run check`, because Yarn 1 has a `check` of its own.

No lockfile: say so in the report, and take `<pm>` from the `packageManager` field (`bun@1.3.8`
means `bun`), else from the commands the project's `CLAUDE.md` or `README.md` gives, else
`npm`. More than one lockfile: the one matching `packageManager`, else the first in table
order, and say so in the report. Every script command below is `<run> <script>`.

**Scripts**, from `scripts` in the root `package.json`:

| Check | Script | When the script is absent |
|-------|--------|---------------------------|
| Typecheck | `typecheck` | report `not defined` |
| Lint | `check` and `lint`, each that is defined | report `not defined` |
| Tests | `test` | report `not defined` |
| CI guards | `verify` | report `not defined` |

`not defined` is neither a pass nor a failure. Do not substitute a guessed command.

**Declared checks**, from `checks` in `<root>/.outputease-workflow/config.json`. When that file
exists, read it. Each entry of `checks` is a command line the project declares, to run from the
repository top, `<root>`; step 3 runs them after the scripts. With no file, no `checks` key, or
an empty `checks` list, there are no declared checks.

A malformed file is a failure, never an absence. It is malformed when it is not valid JSON, is
not a JSON object, holds a `scopes` or `checks` value that is not a list of non-empty strings,
or holds a `scopes` list with a repeated entry (`checks` may repeat, and any other key is the
project's own and is not a fault). Then run none of its checks, report
the file and the fault on the report's Declared row as `ERR`, and give the verdict
`DEV CHECK FAILED`.

### 3. Run the Checks in Parallel

When the project has a `package.json`, run each defined script as its own Bash call, in
parallel. Add no redirection: a call shows both output streams.

**Check 1: Typecheck**

```bash
<run> typecheck
```

**Check 2: Lint** (each of the two that is defined)

```bash
<run> check
```

```bash
<run> lint
```

**Check 3: Tests**

```bash
<run> test
```

- Quote per-package pass/fail totals. A turbo pipeline prints `Tasks: N successful` even when
  it replayed cached results, so the task count is not evidence.
- After a pull or merge that brought in new workspace members, re-run the tests with
  `--force` (`<run> test --force`; under npm, `<run> test -- --force`): turbo can replay a
  green result recorded on another machine for a package whose dependencies are not installed
  here.

**Check 4: CI guards**

```bash
<run> verify
```

A project's `verify` script is its statement of every guard its CI runs beyond typecheck, lint
and tests: docs and data validators, generated-file drift checks, sync checks and the like, each
run the way CI spells it. Report every guard it lists as failed, not only the first, and relay
the fix command each failing guard prints.

**Check 5: Declared checks** (after the scripts above, when step 2 found declared checks, and
only on a run with no option: no option in User Input Options names them)

Run each entry of `checks` as its own Bash call, one at a time, in the order listed. An entry is
written for the repository top, so run it there without moving the session: as written when the
session's directory is `<root>`, and in a subshell that enters `<root>` first when it is not,
`(cd "<root>" && <entry>)`, whose change of directory ends with the call. Exit status `0` is
OK, anything else is ERR. Report each entry on its own row, the command as the project wrote it.

### 4. Security Quick-Scan

Four Bash calls, each run on its own and as it is written here. Each covers the whole repository
whichever directory the session is in, and none changes the session's directory.

The scan covers what a commit could take from this tree: staged changes, unstaged changes to
tracked files, and untracked files git does not ignore.

**Env files a commit could pick up** (staged, modified, or untracked and not ignored). The
`:(top)` pathspecs match from the root, whichever directory git runs in:

```bash
git status --porcelain --untracked-files=all -- ":(top)*.env" ":(top)*.env[.~]*"
```

A template such as `.env.example`, or a file that the change takes out of git (status `D` and no
other letter), is no finding. Any other line is an issue. A file that no commit holds has the status `??`,
or an `A` that no merge brought in: add it to `.gitignore`, and unstage it if it has the `A`.

A file that a commit already holds may be there on purpose, as one that a team shares. Name it, and ask the
user two things: whether the change adds a secret, and whether the file should leave git. Say what leaving
does: the next commit removes the file for everyone who pulls it, and a later switch to a branch that still
has it can overwrite changes made here. Then go by the answers:

- **It should leave git**: unstage it, run `git rm --cached` on it, and add it to `.gitignore`.
- **It stays, and the change adds no secret**: it is no finding. Leave it as it is, and name it in the report.
- **Anything else, no answer included**: it stays an issue. Unstage the change, unless a merge brought it, so
  that the next commit does not take it.

**Secret-shaped strings in staged changes**, then **in unstaged changes to tracked files**. Git
matches the pattern against the lines each change adds or removes (`-G`), which is what a
commit carries, and prints the name of each file that matches. `--text` and `--no-textconv` have it read
every file as it is, also one that git calls binary or shows through a converter. The empty
`--relative=` keeps a `diff.relative` setting of the user's from narrowing the scan to the session's
directory:

```bash
git diff --cached --name-only --text --no-textconv --relative= --diff-filter=d -G "^[Ss][Kk]-[A-Za-z0-9_-]{20}|[^A-Za-z0-9][Ss][Kk]-[A-Za-z0-9_-]{20}|[RrSs][Kk]_[Ll][Ii][Vv][Ee]_[A-Za-z0-9]{16}|[Aa][Pp][Ii]_[Kk][Ee][Yy][[:space:]]+=|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[^[:space:]]|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy][[:space:]]+=|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|-{5}[Bb][Ee][Gg][Ii][Nn][A-Za-z ]+[Pp][Rr][Ii][Vv][Aa][Tt][Ee] [Kk][Ee][Yy]-{5}"
```

```bash
git diff --name-only --text --no-textconv --relative= --diff-filter=d -G "^[Ss][Kk]-[A-Za-z0-9_-]{20}|[^A-Za-z0-9][Ss][Kk]-[A-Za-z0-9_-]{20}|[RrSs][Kk]_[Ll][Ii][Vv][Ee]_[A-Za-z0-9]{16}|[Aa][Pp][Ii]_[Kk][Ee][Yy][[:space:]]+=|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[^[:space:]]|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy][[:space:]]+=|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|-{5}[Bb][Ee][Gg][Ii][Nn][A-Za-z ]+[Pp][Rr][Ii][Vv][Aa][Tt][Ee] [Kk][Ee][Yy]-{5}"
```

**Secret-shaped strings in new untracked files.** `":(top)"` lists the untracked files of the
whole repository, relative to the session's directory, which is where `grep` then opens them:

```bash
git ls-files -z --others --exclude-standard -- ":(top)" | xargs -0 grep -lE -e "^[Ss][Kk]-[A-Za-z0-9_-]{20}|[^A-Za-z0-9][Ss][Kk]-[A-Za-z0-9_-]{20}|[RrSs][Kk]_[Ll][Ii][Vv][Ee]_[A-Za-z0-9]{16}|[Aa][Pp][Ii]_[Kk][Ee][Yy][[:space:]]+=|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[^[:space:]]|[Aa][Pp][Ii]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy][[:space:]]+=|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[^[:space:]]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee]_[Kk][Ee][Yy]=[[:space:]]+[^[:space:]]|-{5}[Bb][Ee][Gg][Ii][Nn][A-Za-z ]+[Pp][Rr][Ii][Vv][Aa][Tt][Ee] [Kk][Ee][Yy]-{5}" -- /dev/null
```

The pattern, in any case of letters: `sk-` keys (OpenAI, Anthropic and similar), Stripe secret
and restricted keys, `api_key` and `private_key` assignments (including prefixed names, and not the
empty one of a template), and PEM private-key headers. Stripe publishable keys are public by
design and are not flagged. The two `git diff` commands also stand in `allowed-tools`, word for word,
because Claude Code asks before `--text`, and refuses it in a run that nobody watches. So the pattern
has no round bracket and no run of dashes, which break that line, and no star, which widens a grant.

**All three print file names only, never the matching line.** A hit is a secret-shaped value,
and printing it would put the value in the transcript the scan exists to keep it out of. For
the same reason, do not open a flagged file or quote its lines to decide whether a hit is real:
report each file by name and leave the judgement to the user. A staged or unstaged hit can be a
line the change removes, and the untracked scan reads whole files, so a hit there can be a file
that documents a pattern. Say which names look like that.

**Read each call's result as clean, hits, or did not run**, from all of its output and its exit
status together. The Bash tool shows stdout and stderr as one stream, so first drop two kinds of
line that are neither a result nor a fault: git's `warning:` that LF will be replaced by CRLF or CRLF
by LF, and `grep: <path>: Is a directory`, for a nested checkout or a link to a folder, from which a
commit takes no file. Then judge every line that is left:

| Call | Clean: no output, and exit status | Hits: every line is |
|------|-----------------------------------|---------------------|
| Env files | `0` | a `git status` line for an env file, its path from `<root>` |
| Staged | `0` | a file name, from `<root>` |
| Unstaged | `0` | a file name, from `<root>` |
| Untracked | `123` with GNU `xargs`; `1`, or `0` when nothing is untracked, with BSD `xargs` (macOS) | a file name, from the session's directory |

- **Clean**: no output at all, and an exit status from the *Clean* column.
- **Hits**: output in which every line is of the kind in the *Hits* column, with exit status
  `0` or one from the *Clean* column. Report each file by name.
- **Did not run**: anything else. A line that is not a result (git's `fatal:` or `warning:`,
  `grep:`, `xargs:`, a shell error) or an exit status outside those means the call failed or
  read only part of the tree, whatever else it printed: git outside a repository exits `128` or
  `129`, and a `grep:` line names a file that was not read. Report the security row as
  `ERR`, name the call and quote its first error line, list any file names it did print, and
  never report it as clean.

### 5. Generate Quick Report

```
DEV CHECK RESULTS ([pm])
===================================================================

| Check      | Script      | Status               | Details                           |
|------------|-------------|----------------------|-----------------------------------|
| Typecheck  | typecheck   | OK/ERR/not defined   | [No errors | X errors in Y files] |
| Lint       | check|lint  | OK/ERR/not defined   | [Clean | X warnings, Y errors]    |
| Tests      | test        | OK/ERR/not defined   | [per-package passed/failed]       |
| CI guards  | verify      | OK/ERR/not defined   | [All passed | failing guards]     |
| Declared   | [entry]     | OK/ERR               | [Passed | exit code and first error line | config fault] |
| Security   | (git)       | OK/ERR               | [Clean | X files flagged | did not run: call] |

Not checked locally: [jobs from "What a Green Run Does Not Cover"]
===================================================================
```

When the project has no package manifest, the header reads
`DEV CHECK RESULTS (no package manifest)` and the four script rows are left out. The Declared
row repeats once per entry of `checks`, and is left out when the project declares none; a
malformed `.outputease-workflow/config.json` gives one `ERR` row naming the file and the fault.
A run narrowed by an option shows only the row it asked for: a `typecheck` run has no Security
row, and a `sec` run has only the Security row.

### 6. Summary Based on Results

Exactly one verdict applies, the first that fits: FAILED when any row is `ERR` (a script or a
declared check that failed, a malformed `.outputease-workflow/config.json`, a security hit, or a
scan that did not run); on a run with no option, NO CHECKS SET UP when nothing ran but the secret
scan; on a run narrowed by an option, SECURITY ONLY when it asked for the secret scan alone and
the scan is clean, and NOTHING RAN when the check it asked for is `not defined`; PASSED when at
least one check ran besides the secret scan and all are green. A narrowed run's verdict covers
only what it asked for.

**If ALL PASS** (at least one check ran besides the secret scan, and every check that ran is
green; `not defined` rows do not fail the run):

```
DEV CHECK PASSED
---------------------------------------------------------------------
All defined checks passed.

Next steps:
- Continue coding
- /commit wip - Save progress (WIP commit)
- /commit - Create proper commit when ready
```

**If a run with no option ran nothing but the secret scan, and it is clean:**

```
DEV CHECK: NO CHECKS SET UP
---------------------------------------------------------------------
Only the secret scan ran, and it is clean. Nothing else was checked.

Add checks as [package.json scripts: typecheck, check or lint, test, verify | commands in "checks" in .outputease-workflow/config.json].
```

On the add line, name the way that fits the project: `package.json` scripts where it has a
`package.json`, `checks` entries where it has `.outputease-workflow/config.json`, both where it
has both or neither.

**If a `sec` or `security` run's scan is clean:**

```
DEV CHECK: SECURITY ONLY, CLEAN
---------------------------------------------------------------------
The secret scan ran, as asked, and it is clean. No other check ran.
Run /dev-check with no option to run every check the project has.
```

**If a narrowed run's check is `not defined`:**

```
DEV CHECK: NOTHING RAN
---------------------------------------------------------------------
[Check] ([script]) is not defined in this project, so nothing was checked.
Run /dev-check with no option to run every check the project has.
```

**If ANY FAIL:**

```
DEV CHECK FAILED
---------------------------------------------------------------------
[X] issue(s) need attention:

[If typecheck errors:]
Typecheck Errors:
- [file:line] [error message]

[If lint errors:]
Lint Errors:
- [file:line] [error message]

[If test failures:]
Failed Tests:
- [package] [test name]

[If CI guard failures:]
Failed Guards:
- [guard command] -> [the fix command it printed]

[If declared check failures:]
Failed Declared Checks:
- [command as written] -> [exit code, first error line]

[If .outputease-workflow/config.json is malformed:]
Config:
- .outputease-workflow/config.json -> [the fault]

[If security issues:]
Security Issues:
- [file name] [env file a commit could pick up | secret-shaped string; value not shown]
- [scan call] did not run: [its first error line]

```

## What a Green Run Does Not Cover

Anything the project's CI checks a change with that no check of this run covers goes unchecked
locally. Read the workflow files under `.github/workflows/` (or the project's own
CI config), and take only the workflows that run as checks on a change: those a `push` or
`pull_request` event triggers. A workflow nothing but another trigger starts checks no change of
its own, so leave it out: a release or deploy pipeline started by `workflow_run`, and
automation that runs only on a `schedule` or by `workflow_dispatch`. In each check workflow,
every job or step that is not dependency setup and that no check of this run covers is one of them.
Common cases:

- a commit-message lint over a pull request's commit range, which needs the PR's base and head
  (a `commit-msg` hook, where the project has one, lints each message as it is written);
- jobs in a check workflow that run only on a schedule, or against a live registry or service;
- jobs on another operating system's runner;
- production builds with size or performance budgets, and browser jobs.

Name each on the report's `Not checked locally` line, with its workflow file and job, so a green
`/dev-check` is never read as more than it is. A project with no CI config has nothing to name:
say so.

## User Input Options

- Empty - Run all checks
- `build` or `typecheck` - Typecheck only
- `lint` - Lint only
- `test` or `tests` - Tests only
- `ci`, `guards` or `verify` - CI guards (`verify`) only
- `sec` or `security` - Security only
- `--verbose` - Show detailed output

Every option but `--verbose` narrows the run to the checks it names: declared checks do not run,
and the secret scan runs only for `sec` or `security`. `--verbose` changes only the output, so a
run given nothing else is still a run with no option.
