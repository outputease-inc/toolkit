---
name: commit
description: "Create a git commit - stages the work, writes a Conventional Commits message, and commits with hooks enabled. Two modes: a final conventional commit, and a `chore(<scope>): wip <description>` work-in-progress save, which first scans what is staged for secrets. Use when a unit of work is complete, whether or not a commit was asked for, to save unfinished work (`wip`), and when another skill routes its commit step here."
allowed-tools: Read Glob Grep Bash(git status *) Bash(node .outputease-workflow/secret-scan.cjs staged) Bash(node ../.outputease-workflow/secret-scan.cjs staged) Bash(node ../../.outputease-workflow/secret-scan.cjs staged) Bash(node ../../../.outputease-workflow/secret-scan.cjs staged) Bash(git add *) Bash(git commit *)
---

## User Input

$ARGUMENTS

You **MUST** consider the user input before proceeding (if not empty).

## Goal

The single implementation of "make a commit".

## Boundaries

- **Commits only.** No push, no pull request, no amend of a commit that is already pushed, and no
  new branch, apart from the one that keeps a `wip` commit off the default branch (below).
- **No `--no-verify`,** in either mode.
- **Agent-initiated commits are allowed.** An agent may judge a unit of work complete and
  commit it without being asked, in either mode. What that does not reach: pushing, opening a
  pull request, merging one, and amending a commit that is already published. Each of those
  still needs an explicit ask, because none is recoverable by the agent that did it. Step 4's
  breaking-change stop applies with more force to a commit nobody requested, not less.
  (Stated here rather than by reference, because this skill ships to projects that have no
  copy of the section granting it. Where a project *does* state a git-authority policy, that
  policy wins over this bullet — in the OutputEase monorepo it is Git Workflow § Axis 3.)
- **Held-back work stays held back.** Work the user asked you not to commit is not swept in
  because it happens to be staged. A `.env` file or a secret-bearing artifact is never staged, unless
  the user has said that it holds no secret.
- **Which of the two modes** turns on one question: is this unit of work finished? Finished is
  final mode; mid-flight is work-in-progress, as before a break or something risky.
- **A `wip` commit on the default branch (usually `main`) is permanent**: no hook rejects it, and no
  later step cleans it up. Make one there only when the user asked for this one. In any other case
  finish the unit and commit it in final mode, or move the work to a branch first:
  `git switch -c <prefix>/<name>` takes the working tree with it.
- **No `wip` commit in the middle of a merge, a rebase, a cherry-pick or a revert.** It would end the
  merge, or put a commit of its own into the series. The files are safe where they are: stage and unstage
  nothing, and say what is under way and which command of git goes on with it or aborts it. A merge with
  every conflict solved is finished work: run `/dev-check`, which has the secret scan of that mode, and
  commit it in final mode.

## Modes

| Mode | When | Subject form |
|------|------|--------------|
| **Final** (default) | Work is complete and ready to stand in history | `<type>(<scope>): <description>` |
| **Work-in-progress** | Saving progress mid-session | `chore(<scope>): wip <description>` |

**Selecting the mode.** An invocation whose argument text begins with the word `wip`
selects work-in-progress, and the remainder of that text becomes the description. With nothing
after `wip`, take the description from the staged files, in under 50 characters:
`chore(auth): wip middleware + tests`. Every other invocation is final mode. A caller routing here
for a mid-session save says so explicitly: `/commit wip <description>`.

**Before a branch lands, squash its `wip` commits.** An agent has no editor for `git rebase -i`, so
use `git reset --soft <commit>`, where `<commit>` is what `git merge-base HEAD <base-branch>` prints
and never the branch itself, and then commit in final mode.

## Message Rules

```text
<type>(<scope>): <description>

[optional body]

[optional footer(s)]
```

**Types** — `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`,
`style`, `test`. Pick by what the change does, not by its size.

**Scope**: the vocabulary is the scope list from the first of these that applies (first
match wins):

1. the `scope-enum` in the project's own commitlint configuration (a `commitlint.config.*`
   file, a `.commitlintrc*` file, or a `commitlint` key in `package.json`), when it sets one;
2. the `scopes` in `.outputease-workflow/config.json`, when that list is non-empty;
3. any scope or none, when neither of the above applies.

From a list, take the touched package where the change sits in exactly one, and `repo` where
it spans several or touches repository-level configuration, when the list holds those names. With a
list that holds neither, use no scope. Read the list from its file rather than recalling it; that file is what enforces. **The list
wins on conflict**: when a scope named in an instruction block, a doc, or this file disagrees
with it, the list is right, because it is the thing that rejects the commit. Unless the
project's commitlint configuration turns `scope-empty` on, a bare `<type>: <description>` is
a valid and acceptable degenerate form.

**Description** — imperative mood ("add", never "added" or "adds"), no trailing period.
The whole header stays within **100 characters** (`header-max-length`), and its subject
must not be start-case, pascal-case or upper-case (`subject-case`). Lowercase opening.

**Body** — include one when the *why* is not obvious from the subject. Skip it when the
subject already says everything. Wrap at 100 characters per line.

**Breaking changes** — an exclamation mark after the type or scope (`feat(db)!: …`), a
`BREAKING CHANGE:` footer, or both. Surface it rather than burying it in a body paragraph: it
is the first of Git Workflow's pull-request triggers, and step 4 below checks for it. Whether
the work then needs a pull request is Git Workflow's call, not this skill's.

## Execution

### 1. Read the state

```bash
git status --short
git diff --stat
git diff --cached --stat
```

Enough to name what changed and to see whether anything is already staged. In work-in-progress mode, run
`git status --long` too: only the long form says that a merge or another operation is under way, and then
no `wip` commit is made (see Boundaries).

### 2. Stage

Stage the work the commit is meant to carry. A file that step 1 shows with a letter in both
columns, such as `MM`, is staged in part: `git add` takes the rest of it too, so add it only when
the rest belongs in this commit. Never stage a file the user asked to keep back. Never stage a `.env`
file or a secret-bearing artifact either, such as a signing key, a key store, or a licence file that
unlocks a program (not the project's own `LICENSE`), unless the user has said that it holds no secret. Go
by what the file is: the secret scans look for text in the shape of a secret, and most such files hold none
of that text.

**Stage by explicit path.** `git add <path> <path> …` — never `git add -A`, never `git add .`,
never `git add -u` across the whole tree. A checkout can be shared with another agent editing
concurrently, and a blanket add sweeps that agent's in-flight work into your commit; it also
picks up untracked files nobody looked at. A long file list is still an explicit list; length
is not a reason to reach for the sweep. A line of step 1 that ends in `/` is a whole new folder:
list what is in it with `git status --short --untracked-files=all <folder>` before you add it.

**Binary files are part of the work**: stage a picture, a sound, or a model like the rest. In both modes,
once everything is staged, look at the sizes. Never put this command into one call with the commit,
because you have to read the list first:

```bash
git diff --cached --stat --relative=
```

A line such as `Bin 0 -> 60000000 bytes` ends in the file's new size. Read the whole list, also where the
shell tool cuts it short. Before you run the commit, name each file whose new size is over 52428800
bytes (50 MiB) in a message to the user. The report in step 6 does not replace this warning, because the
commit is made by then. In the warning:

- Give the whole path, from `git status` in step 1 or from the list of its new folder, because `--stat`
  shortens a long one.
- Say that GitHub refuses a file over 100 MiB, and that taking one out later means rewriting history.

The warning stops nothing: it needs no answer, so go on to the next step in the same turn.

A file in large-file storage (git-lfs) shows the few lines of its pointer and no size, so it gets no
warning. The list has two blind spots: a large text file, such as a scene, shows lines and no size, and a
file that was only moved shows neither.

### 2.5. Scan what is staged for secrets (work-in-progress mode)

Final mode skips this step: `/dev-check`, which belongs before a finished commit, has the same scan.

**After staging, and never before it.** Every scan in this step reads the INDEX. Before step 2 this
save is not in it, and a scan would report clean without having looked at anything.

```bash
# secret-bearing dotfiles that are actually staged, anywhere in the repository
git diff --cached --name-only --relative= --diff-filter=d -- ":(top)*.env"
git diff --cached --name-only --relative= --diff-filter=d -- ":(top)*.env[.~]*"
```

Keep one pattern to a command: with two, Claude Code blocks the command in a session that was started
below the root.

An `.env.sample`, `.env.template` or `.env.example` in the list is no finding: a template carries no
values and is expected in a commit. Nor is a new file that the user has said holds no secret. **Any
other file in the list stops the commit.** Name it, and say what to do: add its path to the
`.gitignore` at the top of the repository, unstage it with `git reset -- ":(top,literal)<file>"`, and
start again.

That is for a new file. One that a commit already holds may be shared on purpose: leave `.gitignore`
alone, and ask whether the change adds a secret. Commit it only when the user says that it adds none. With
no such answer unstage the change, and stop.

Then scan what the staged changes add:

```bash
# Reads the index, not the working tree. Prints file names and kinds, never a value
node .outputease-workflow/secret-scan.cjs staged
```

The path starts at the repository root. In a session below it, put in front of the path what
`git rev-parse --show-cdup` prints, as in `node ../../.outputease-workflow/secret-scan.cjs staged`. In a
submodule, a linked worktree or another repository inside the project that has no such script of its own,
name the script of the project around it, as in `node ../.outputease-workflow/secret-scan.cjs staged`: it
scans the repository that the session is in.

The last line is the result. `RESULT: clean`: go on. `RESULT: <n> to look at`: each line above it names a
file and what it may hold. With any other last line the scan **did not run**: say so with its reason, and
commit only after a yes. When Node.js says `Cannot find module`, correct the path and run it once more.
Where the project has no such script, tell the user that it may be in another clone and not committed, or
that `outputease update`, run in the folder with the `.outputease` file, brings it. Do not run that
yourself.

Never open a flagged file or quote its lines to confirm a hit: that would copy the secret into the
transcript.

**When it names a file**, say that the file may hold a secret, and that removing one later does not
take it out of git's history. Commit only after a yes, or when every staged change in that file is your
own, from this session, and you know that none adds a secret, as with a made-up key in a test. In any
other case unstage each of those files that you staged, with `git reset -- ":(top,literal)<file>"` (a
moved file by both its names), because the next commit takes whatever is still staged. Where the list
ends in `... and <n> more`, unstage all that you staged. Then stop without committing, and name them.

### 3. Compose the message

Apply the rules above to what step 1 showed. One logical change per commit — when the diff
carries two unrelated changes, say so and propose splitting it rather than writing a
subject that covers both.

### 4. Self-check the pull-request triggers

Hold the composed message against the branch you are on:

```bash
git branch --show-current
```

If the message carries an exclamation mark after the type or scope **or** a
`BREAKING CHANGE:` footer, and the current branch is the default branch (usually `main`),
**stop and tell the user**: pull-request trigger 1 has fired and the change is about to land
directly on that branch.

Say which of the two signals you found, name the options (redo the work on a branch and open a
pull request, or confirm the direct commit is what is wanted), and wait for the answer. This is
advice, not a refusal — "commit it anyway" gets the commit.

The remaining triggers belong to Git Workflow. Do not re-derive them here.

### 5. Commit

Run the commit only once you have read what the steps above printed: the sizes, and in a `wip` save the
secret scans. Never put it into one call with those commands, or into a call sent together with them.

```bash
git commit -m "<type>(<scope>): <description>"
```

A message with a body goes in through standard input, so that the shell changes nothing in it and
no file has to be made. Keep the quotes around the first `EOF`:

```bash
git commit -F - <<'EOF'
<type>(<scope>): <description>

<body>
EOF
```

Where the shell has no here-documents, or a guard for secret files stops at a name in the message,
write the message to a file and pass its path: `git commit -F <path-to-message-file>`.

**These forms take everything that is staged, whoever staged it.** When that includes work that is
not part of this commit, name the files that are: put `-- <path> <path>` on the `git commit` line,
with both names of a moved file. The rest stays staged. A file named this way goes in as it is on
disk, so do not use this for one that is staged in part or was taken out with `git rm --cached`.

**Commit as the configured author.** Use the identity the checkout already resolves to — run
`git commit` plainly, and never pass `-c user.email=…` or `-c user.name=…` on the command
line. If the identity looks wrong, fix it where it lives (`git config --local user.email …`) rather
than papering over it at the call site.

**A rejected commit is information.** When `commit-msg` rejects the subject, fix the
subject. When `pre-commit` rejects a generated file, fix its neutral source and regenerate.
Neither is a reason to pass `--no-verify`.

### 6. Report

Commit hash, the subject as committed, file count, and branch. State plainly that nothing
was pushed. Name each file that stayed out because it may hold a secret, and once more each large file
that step 2 warned about.
