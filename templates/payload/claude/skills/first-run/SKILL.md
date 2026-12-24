---
name: first-run
description: "One-time guided first-run setup for a freshly scaffolded project. Walks the user through the parts an install command cannot: which environment variables to fill and where to get each value (the user writes them into the project's local env file), MCP server auth and trust, the Claude Code plugins, and verifying the app boots, then hands off to /quickstart. Use on the first run of a new scaffold, or when the user asks to set up, get the project running, configure env or MCP, or reports the app will not start. The agent guides and verifies; the user writes secret values and runs external commands. Self-retiring via a .outputease-first-run marker."
allowed-tools: Read Glob Grep Write AskUserQuestion Bash(node --version) Bash(node .outputease-workflow/setup.cjs) Bash(bun install) Bash(npm install) Bash(pnpm install) Bash(yarn install) Bash(bun install --ignore-scripts) Bash(npm install --ignore-scripts) Bash(pnpm install --ignore-scripts) Bash(yarn install --ignore-scripts) Bash(bun run prepare) Bash(npm run prepare) Bash(pnpm run prepare) Bash(yarn simple-git-hooks) Bash(bun run typecheck) Bash(npm run typecheck) Bash(pnpm run typecheck) Bash(yarn typecheck)
disable-model-invocation: true
---

## Goal

Get a freshly scaffolded project actually running. This covers the error-prone,
interactive steps a README and the post-scaffold summary cannot: filling env
vars, authenticating/trusting MCP servers, installing the project's Claude Code
plugins, and confirming the app boots. Runs once, then hands off to your agent's
session-start routine (in Claude Code, `/quickstart`) and retires itself. It also
sets up the project's commit-message check in this clone, where the project
ships one.

## When to Use

- The first run of a project just created with `outputease init` or
  `outputease workflow`, or of a fresh clone of one.
- The user asks to set up, get the project running, configure env or MCP, or
  reports the app will not start, and `.outputease-first-run` is absent.

## Safety rules (read first, apply in every phase)

1. **Never read or write the local env file**, such as `.env.local` (step 2 says
   where it is). Show the exact line, with a placeholder for the value, and have
   the USER put it in. In Claude Code, Codex and OpenCode the project's hooks
   refuse the usual ways to open that file. The rule holds where no hook runs too.
2. **Never write a real value into `.env.example`.** It is a committed
   placeholder catalog; read it, do not edit it.
3. **Never echo, quote, confirm-back, or summarize a secret value.** Refer to a
   variable only by name ("noted `DATABASE_URL`"). Never run `printenv`, `env`,
   or `cat` on env files. Treat any inline token in an MCP config as a secret.
4. **External or irreversible commands: print, do not run.** For starting a
   database, linking a host, `gh auth`, installing plugins, or minting a
   token/secret, print the exact command and let the USER run it and paste back
   the result.
5. **Git: never `git add -A` / `git add .` / `git add -f`; never add a remote or
   push.** Stage an explicit path list only.

## Tiers (what "guided" means on each agent)

- **Claude Code:** `/first-run`. The skill may run only these without asking: the
  dependency install, the typecheck, and the commit check's setup. The host asks
  before any other command that changes something, unless the project's settings
  or the user's own allow it. The settings that `outputease init` writes do so
  for `dev` and `build`.
- **OpenCode / Gemini CLI / Antigravity / Codex:** `/first-run`, and in Codex
  `$first-run`. The host may not ask before a command, so hold to safety rule 4
  strictly.
- **Grok Build / Copilot / Devin Desktop (Windsurf):** shell execution is not
  guaranteed. Degrade every step to "here is the exact command / value to set by
  hand" so a human can follow it.

## Per-target MCP config location

Read THIS agent's own MCP config (do not assume `.mcp.json`):

| Agent | MCP config file |
|-------|-----------------|
| Claude Code | `.mcp.json` |
| Codex | `.codex/config.toml` (repo must be trusted) |
| Gemini CLI | `.gemini/settings.json` |
| Antigravity | `.agents/mcp_config.json` |
| OpenCode | `opencode.json` |
| Grok Build | `.cursor/mcp.json` |
| Copilot | `.mcp.json` |
| Devin Desktop (Windsurf) | `.devin/mcp_config.json` |

## Procedure

### 0. Gate and detect

- If `.outputease-first-run` exists, tell the user the project is already set up
  and stop unless they explicitly want to re-run.
- Check that Node.js is on the PATH (`node --version`). The hooks that guard
  secret files in Claude Code and in Codex run on it, and so does the commit
  check. Where `SETUP.md` names a version to have, tell the user when theirs is
  older. If Node.js is missing, setup is blocked. Tell the user to install it and to
  start the agent again from a new terminal, and end at the "when blocked" path in
  step 7.
- In Claude Code a missing Node.js can also show as a refusal: each read, edit and
  shell command is stopped because a hook cannot start. Do not look for a way
  around it. Ask the user to run `node --version` in a terminal of their own. If
  that fails, Node.js is missing. If it prints a version, Claude Code was started
  without that Node.js on its PATH: the user closes it and starts it again from that
  same terminal. If calls are still refused after that, a file in `.claude/hooks/` is
  missing or broken, and the user restores it from git in that terminal. Setup is
  blocked in each of these cases.
- Otherwise detect state from files that hold no secrets: `.env.example` (the
  required-var catalog), `package.json`, whether `node_modules` is there (are deps
  installed?), and this agent's MCP config. The name of the lock file tells the
  package manager; do not open it, since Claude Code's hook refuses that.
- Also note whether `scripts/install-claude-plugins.sh` (step 4) and
  `.outputease-workflow/setup.cjs` (step 5) exist. Any of these files may be
  absent: a step whose file the project lacks does not apply, and a folder with no
  code skips most of them.

### 1. Install dependencies (safe, local, automatic)

Skip this step when the project has no package manifest (`package.json`): there
is nothing to install, so the step does not apply.

A project from an older toolkit has a `simple-git-hooks` entry in `package.json`.
With a `.simple-git-hooks.cjs` beside it, nothing reads the entry: go on to the
install. Without that file, the install replaces the hooks of the nearest git
repository. Where that is one around the project, so `git rev-parse --show-toplevel`
names a folder above the project's, do not install yet: that repository would lose
its hooks, and each commit in it would be refused. Tell the user, and have them take
the entry out first, and the script that runs `simple-git-hooks`. Where it is the
project's own, look into `.git/hooks` before the install, past the `.sample` files. A hook there without `SKIP_SIMPLE_GIT_HOOKS` in it
is the user's, and the install would delete it. To keep such hooks, the user first adds
`"preserveUnused": true` to the entry. That does not save a `commit-msg` hook of theirs:
to keep that one, the user takes the entry out, and that script.

If dependencies are not installed, run the project's install command
(`bun install`, `npm install`, `pnpm install` or `yarn install`). This is safe
to run for the user. Judge whether it succeeded by the exit code and whether
dependencies actually installed, not by stderr text: some
`prepare`/`postinstall` scripts print warnings (even lines like `fatal:`) while
still exiting 0.

If install fails, surface the exact error verbatim: it names the cause and is
what the user needs. If it looks like a postinstall script erroring, retry once
with the manager's `--ignore-scripts` flag (a common, recoverable case). Other
failures, such as an unresolvable dependency version or a registry or network
error, are not fixed by any install flag, so do not present one as the remedy.
Either way, if dependencies still are not installed, treat setup as blocked: you
may continue guiding env, MCP and plugins and run the commit check (steps 2-5,
which do not need dependencies), but skip the verify step (step 6) and end at the
"when blocked" path in step 7. Do not retire first-run on a project that is not
set up.

Once dependencies are installed, look at the commit check. This part applies where
the project has a `.simple-git-hooks.cjs`, or the entry in `package.json` that an
older one has. Bun, npm and pnpm set the check up in this clone as they install,
through the project's `prepare` script. Two cases need a command of their own,
which is safe to run for the user:

- After an install with `--ignore-scripts`, which leaves `prepare` out, run it once:
  `bun run prepare`, `npm run prepare` or `pnpm run prepare`.
- With Yarn, always run `yarn simple-git-hooks` once, also when the packages were
  there already. Yarn's install may leave the check out.

Where the project stands below the folder that `git rev-parse --show-toplevel` names,
run neither, and tell the user that the check does not run there: it needs a git
repository of the project's own. With `.simple-git-hooks.cjs`, a `commit-msg` hook of
the user's own stays as it is, and the check is not set up beside it. Nor is it where a
`core.hooksPath` for all of the user's repositories has git read its hooks elsewhere. The
install, or the command, then prints `No commit check is set up` and why: pass that on.
It prints nothing where the user's hook runs commitlint itself.

### 2. Environment variables (guide; the user writes the values)

Skip this step when the project has no `.env.example`.

First find the local env file, the one that takes the real values:

- The head of `.env.example` names it, counted from the folder that
  `.env.example` is in: `.env.local`, or `apps/web/.env.local` in a monorepo.
- An app reads the env files of its own folder, not those at the root of a
  monorepo. Where the head in an older monorepo names a file at the root, take the
  same name in the app's folder.
- Where the head names none, take the file that the project's README names, and
  ask the user when it names none either.

Git ignores that file, so a fresh clone does not have it. The user then makes it,
as a copy of `.env.example`.

For each var in `.env.example` (and any the installed stack needs), tell the user
what it is and where to get the value. In a project from `outputease init` the
comments above the var say both. Then show the exact line to put into the local
env file, and name the file by its path. The user edits it. Confirm completion by
asking, or by the boot check in step 6, never by reading the values back.

If `.env.example` is a generic stub, with every var commented out and none
required, say so plainly instead of walking placeholder lines: tell the user the
env vars their actual stack needs come from that stack's own docs, and that they
add them to the local env file as they wire each service.

### 3. MCP servers (guide; print external commands)

Skip this step when this agent's MCP config does not exist or lists no servers.

For each server in this agent's MCP config: explain what it does and print the
auth/trust step. A newer `SETUP.md` has a table that says what each server is for and
whether it asks for a sign-in. Where the project has no such table, tell the user
that a server that needs a sign-in shows it on its first use. In Claude Code the user
signs in with `/mcp`.

Claude Code asks the user to approve the servers the first time. Codex asks the user
to trust the project and each of its hooks. Until they do, its MCP servers do not
load and its guards do not run.

For token-bearing servers, tell the user to obtain the token and set it as an
env-var reference (never inline a token into committed config). Where the project
has `.agents/mcp/servers.json`, each agent's config is generated from it: the user
makes the change there and then runs the project's `agents:generate` script, which
brings it into those files. Some servers need more than a token: a CLI-backed server
may require that CLI to be installed and authenticated first (an external command,
so print it and do not run it).

### 4. Plugins for Claude Code (guide; the user runs the script)

Skip this step when `scripts/install-claude-plugins.sh` does not exist, or when the
user does not work with Claude Code.

Read the script. It installs each plugin whose `claude plugin install` line stands
free, and only offers those behind a `#`. Tell the user in a few words what the
first ones do, and that the others are there. Where every one is behind a `#`, the
script installs nothing as it is: say so, and go on. A user who wants one of them
takes its `#` away first.

Then look at how its `claude plugin` lines end. With `--scope project` or
`--scope local` they install for this project only, never for the whole machine. A
script from an older toolkit names no scope, and its lines install for every project
on this machine. Say so. To keep the plugins in this project, the user first adds
`--scope project` to the end of each `claude plugin` line, or `--scope local` where
the project has `.agents/`. An older `SETUP.md` can give such lines with no scope
too: go by the script.

Each clone needs this once, and the user runs it, because it downloads other
people's code. Print `bash scripts/install-claude-plugins.sh` for a terminal of
their own, in the project's folder. With `--scope project`, Claude Code notes the
plugins in `.claude/settings.json`, which the user commits for the team. With
`--scope local`, it notes them in `.claude/settings.local.json`, for this clone
alone. They work from the next session on. On Windows without Git Bash or WSL, the
user pastes the script's `claude ...` lines into a terminal in the project's folder.

### 5. Commit check (when `.outputease-workflow/setup.cjs` exists)

Run this step only when `.outputease-workflow/setup.cjs` exists: it sets up the
project's commit-message check in this clone, and it needs Node.js (step 0). It
is local and safe to run for the user, since it writes only this clone's own git
hook:

```bash
node .outputease-workflow/setup.cjs
```

It reports one of three outcomes, and each counts as handled:

- **installed**: the check now runs on every commit in this clone;
- **already installed**: an earlier run set it up;
- **skipped**: something else is in charge of commit hooks (a hook manager, a
  `core.hooksPath` setting, another `commit-msg` hook, or the project's own
  commitlint), and nothing was changed.

Tell the user which outcome it got. For skipped, relay the lines it printed to add
to that tool, and the command that turns the check on in this clone where it
printed one, so the user can wire the check in by hand. In a fresh clone that
command can be all that is left to do. For already installed, relay what it
printed about a launcher that it left as it was, and the command where it printed
one: without that, git can be skipping the check. A non-zero exit is a failure,
not one of the three: quote its error and end at the "when blocked" path in
step 7.

### 6. Verify

- **Static verify:** if the project defines a `typecheck` script and dependencies
  installed successfully, run it (safe and local): `bun run typecheck`,
  `npm run typecheck`, `pnpm run typecheck` or `yarn typecheck`. Without a
  `typecheck` script this check does not apply. If install was blocked (step 1),
  skip it: typecheck cannot run without dependencies.
- **Runtime boot (conditional):** run `dev`/`build` ONLY if the project defines
  them and the external services it needs were provisioned. If the user
  deferred an external service (e.g. a database), a boot failure is expected,
  not a bug: record "boot deferred: start <service>, then re-run" and move on.
  Do not chase an unfixable failure or run a gated external command to force it.

### 7. Hand off and retire

Retire first-run only when setup actually completed: every step that applies
succeeded or was handled. A step that does not apply (no `package.json` to
install from, no `typecheck` script, no MCP config, no plugin script, no
`.outputease-workflow/setup.cjs`) holds nothing back, so a folder with no code
can retire. A deferred external service (the step-6 boot deferral) still counts
as complete, and so does each of the commit check's three outcomes (installed,
already installed, skipped); a failed install, a failed typecheck, or a failed
commit-check setup does not. The three guide steps, env (step 2), MCP (step 3)
and plugins (step 4), count as handled once the user has been walked through
them, and never hold retirement back.

**When complete:**

- Tell the user: one-time setup is done; from now on start each session with
  your agent's session-start / quickstart routine (in Claude Code, run
  `/quickstart`) to load context, not this setup; re-run first-run only after a
  re-clone or environment reset.
- Write the marker `.outputease-first-run` at the project root (a small JSON
  stamp is fine, e.g. `{ "completedAt": "<ISO date>" }`) so this stops offering.

**When blocked** (Node.js is missing, a hook cannot start, or a step that applies
failed or could not be completed: install, typecheck, or the commit check):

- Do NOT write the marker: its absence keeps first-run available for a retry.
- Summarize the blocking step and what the user must resolve: the exact command
  if there is one, otherwise the specific thing to fix (quote the error). Then
  tell the user to re-run first-run once it is resolved.

## Notes

- If the user set the project up by hand and just wants the offer to stop, write
  the `.outputease-first-run` marker and exit.
- This skill is one-time; your agent's session-start routine (in Claude Code,
  `/quickstart`) is the recurring per-session ritual.
