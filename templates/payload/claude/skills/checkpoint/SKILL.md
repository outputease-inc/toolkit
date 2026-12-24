---
name: checkpoint
description: Fast WIP commit - stages, scans the staged content for secrets, and commits through the normal hooks. Records out-of-git session state as a targeted HANDOFF/TODO note; no full handoff rewrite, no backlog sweep, no push. Use during active development to save progress, on your own judgement or on request.
allowed-tools: Read Glob Grep Write Edit Skill Bash(git status *) Bash(git add *) Bash(git commit *)
---

## User Input

$ARGUMENTS

You **MUST** consider the user input before proceeding (if not empty).

## Goal

**A checkpoint is a commit, plus at most a targeted note.** When the session changed project
state OUTSIDE git -- an email sent, a vendor answer received, a blocker cleared -- step 1
records that one fact in `HANDOFF.md` and/or `TODO.md` before committing, because nothing
else in the session would capture it. That cost is proportional to the session.

**Keep the cost small.** A checkpoint fires every 15-30 minutes, so it does nothing whose cost
grows with the backlog: no full `HANDOFF.md` rewrite, no session-log row, no trim-and-reset, no
TODO backlog sweep, no `validate:docs`, no push. `/session-end` does all of that, once.

## When to Use

- Every 15-30 minutes during active development
- Before switching context or trying something risky
- Before stepping away briefly
- After getting a test passing or small milestone
- **At end of session when you don't want to push yet** (defers CI until `/session-end` push)

**An agent may fire this unprompted**, at the cadence above. A work-in-progress save is the commit
that is cheapest to be wrong about: nothing leaves the machine. Where the project states its own
git-authority policy, that policy wins over this paragraph.

**That does not include pushing**, which needs `/session-end` or an explicit ask. Nor is it licence
to sweep up another agent's work: on a shared checkout, step 2.5's explicit-path staging adds only
your own paths. A commit takes everything that is staged, so when files that are not yours are staged
already, commit yours by name (`/commit` step 5).

**Check the branch before saving unprompted.** On a feature branch, checkpoint freely. On the
default branch (usually `main`) a `wip` commit is permanent: no hook or CI job rejects it, and no
later step cleans it up. There, finish the unit and `/commit` it properly, or move the work to a
branch first (`git switch -c <prefix>/<name>` takes the working tree with it).

Choosing between this skill and `/commit` is one question -- **is this unit of work
finished?** No is this skill; yes is `/commit`.

## Execution

### 1. Check for Changes and Session-State Updates

```bash
git status --short
```

Before exiting on a clean **working tree** (`git status --short` empty -- this is about the
files in front of you, not about a linked git worktree), review the current conversation/tool
actions against `HANDOFF.md` and `TODO.md`. A checkpoint must capture meaningful
project-state changes even when they happened outside git, including:

- Emails/drafts sent, vendor/support requests, purchases, account setup, or trial status changes
- Research conclusions, compliance findings, or blocker status changes
- Notion, Vercel, Gmail, calendar, browser, or other external system actions
- Work that changes the next action, priority queue, risks/blockers, or an active TODO backlog item

If external/session state should be recorded, update `HANDOFF.md` and/or
`TODO.md` first, then continue with the checkpoint. Keep it to a targeted note about what
this session changed. Preserve open work, and record only facts established in the session.

**Where the note goes.** The rituals' own format of `HANDOFF.md` has a `**Last Session**` line
above the first `##` heading and a `## Recent Session Log` table. There, and in a `TODO.md`
entry, put the note where the fact belongs. A `HANDOFF.md` that lacks even one of the two, or already
has the section below, is in the project's own format: never reword, move, tick off, or delete a line
there that you did not write. Put the note in this section at the end of the file, under the heading
that fits it:

```markdown
## Session Handoff

<!-- The checkpoint and session-end skills keep this section. The rest of the file is yours. -->

### Priority Queue

### Risks & Blockers

---
```

Add the section when no section with that comment is there. A `TODO.md` with no `## Ideas Backlog`
section is the project's own too: leave it as it is, and put the note in `HANDOFF.md`. Edit each
file in place and keep its line endings.

**If no git changes AND no documentation updates are warranted**:

```
Working tree clean - nothing to checkpoint
```

Exit early.

### 2. Verify and Update Task Completion Status (when spec-kit is installed)

Skip this step silently when spec-kit is not installed, when there is no `specs/` folder, or when no
feature matches. Otherwise it is mandatory, and it never blocks the save. `/session-end` runs this
same step.

1. **Identify current feature** from git branch name (e.g., `022-ui-ux-redesign` -> Feature 022), or
   else from `.specify/feature.json` when this session worked on that feature
2. **Read** `specs/[feature-number]-[feature-name]/tasks.md`
3. **Cross-reference** conversation history and staged/changed files against tasks.md:
   - For each task worked on, check if it's still marked `[ ]` (incomplete)
4. **If unmarked completions found**, update tasks.md:
   - Mark completed tasks with `[x]`
   - Display: `TASK STATUS UPDATED: [list of updated tasks] | Progress: X/Y tasks complete (N%)`
5. **If no updates needed**, confirm: `tasks.md: Status is accurate (X/Y tasks complete)`

### 2.5. Stage the Work

**Stage by explicit path** — `git add <path> <path> …`, never `git add -A`, never `git add .`,
never `git add -u` across the whole tree. `/commit` states the rule in full, and why.

```bash
# Name every path deliberately, tracked and untracked alike
git status --short
# Stage each verified path (code, HANDOFF.md, tasks.md); skip binaries, IDE files, secrets
git add [verified-path-1] [verified-path-2] ...
```

### 3. Security Guard (Fast)

**After staging, and never before it.** Every scan in this step reads the INDEX. Before step 2.5
this save is not in it, and a scan would report clean without having looked at anything.

```bash
# secret-bearing dotfiles that are actually staged, anywhere in the repository
git diff --cached --name-only --relative= --diff-filter=d -- ":(top)*.env"
git diff --cached --name-only --relative= --diff-filter=d -- ":(top)*.env.*"
```

Keep one pattern to a command: with two, Claude Code blocks the command in a session that was started
below the root.

An `.env.sample`, `.env.template` or `.env.example` in the list is no finding: a template carries no
values and is expected in a commit.

**If any other file is listed**:

```
SECURITY BLOCK: .env files detected
---------------------------------------------------------------------
Cannot checkpoint - the following files contain secrets:
- [.env file path]

Actions:
1. Add the listed path to the .gitignore at the top of the repository
2. Remove from staging: git reset -- ":(top,literal)[file]"
3. Then retry: /checkpoint
---------------------------------------------------------------------
```

Exit without committing.

**Also scan the staged content for obvious secret patterns**:

```bash
# Reads the staged blobs, not the working tree, and prints FILE NAMES ONLY:
# -G matches added or removed lines, and --name-only never echoes them.
git diff --cached --name-only --relative= --diff-filter=d -G "(^|[^A-Za-z0-9])[Ss][Kk]-[A-Za-z0-9_-]{20}|[RrSs][Kk]_[Ll][Ii][Vv][Ee]_[A-Za-z0-9]{16}|([Aa][Pp][Ii]|[Pp][Rr][Ii][Vv][Aa][Tt][Ee])_[Kk][Ee][Yy]([[:space:]]+=|=[[:space:]]*[^[:space:]])|-----[Bb][Ee][Gg][Ii][Nn] [A-Za-z ]*[Pp][Rr][Ii][Vv][Aa][Tt][Ee] [Kk][Ee][Yy]-----"
```

Report only the file names it prints. Never open a flagged file or quote its lines to
confirm a hit: that would copy the secret into the transcript. `pk_live_` keys are
publishable by design and are deliberately not matched. Run the command as it is written: it is
`/dev-check`'s, which says why it looks as it does.

**If secrets detected**:

```
WARNING: Potential secrets in staged files
---------------------------------------------------------------------
The following files may contain secrets:
- [file path]

Review these files before committing.
Commit them anyway? Removing a secret later does not take it out of git's history.
---------------------------------------------------------------------
```

Commit only after a yes, or when you wrote the line in this session and know that it holds no value,
as in `API_KEY = process.env.API_KEY`. Otherwise unstage each of those files that you staged, with
`git reset -- ":(top,literal)[file]"` (a moved file by both its names), because the next commit takes
whatever is still staged. Then exit without committing, and name them.

### 4. Generate Description

Analyze staged files to create brief description:

- Count files by type (e.g., "3 components, 2 tests")
- Note primary directory (e.g., "in src/components/")
- Keep under 50 characters

Examples:

- `chore(auth): wip middleware + tests`
- `chore(ui): wip 3 components`
- `chore(web): wip api routes + validation`

The type is `chore`, and the scope follows `/commit`'s scope list: the touched package where
the change sits, or `repo` when it spans several. Use `repo` only when the list allows it
(there is no list, or the list contains `repo`); with a list that lacks it, use no scope.

### 5. Create Commit

Invoke `/commit` in its work-in-progress mode, passing the description from step 4:

```text
/commit wip [generated description]
```

### 6. Display Confirmation

Display a summary showing: commit hash, message, file count, branch name, and a reminder that changes are not pushed.

## User Input Options

- Empty (default): Auto-generate description from changes
- `[message]`: Use provided message instead
  - Example: `/checkpoint auth flow working`
  - Creates: `chore(<scope>): wip auth flow working`

**Note**: Before PR, squash the `chore(<scope>): wip ...` commits into proper conventional commits. Interactive rebase (`git rebase -i`) is not available in the agent runtime — use a non-interactive squash instead: `git reset --soft <commit>`, where `<commit>` is what `git merge-base HEAD <base-branch>` prints and never the branch itself, then a single conventional commit, or `git merge --squash`. (A human operator may use `git rebase -i` directly.)
