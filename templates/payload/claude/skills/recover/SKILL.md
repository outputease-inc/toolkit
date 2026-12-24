---
name: recover
description: "Check what an interrupted session left behind: uncommitted changes, stashes, and the last handoff notes. Use after a crash or a lost session."
allowed-tools: Read Glob Grep Bash(git status *) Bash(git worktree list) Bash(git stash list --format='%gd %cr %gs') Bash(git log --oneline -5)
disable-model-invocation: true
---

## User Input

$ARGUMENTS

You **MUST** consider the user input before proceeding (if not empty).

## Goal

Quickly assess the state after an unexpected session interruption (crash,
network issue, urgent switch). Shows what work might need recovery and suggests
next steps.

**Note**: For normal session starts, use `/quickstart` instead.

## Execution

### 1. Check Git State

Run in parallel:

```bash
git status --long
git worktree list
git stash list --format='%gd %cr %gs'
git log --oneline -5
```

Then look into each other worktree that the list does not mark `bare` or `prunable`, with
`git -C <path> status --long`.

### 2. Check for Uncommitted Work

Parse `git status`:

- Count modified files
- Count staged files
- Count untracked files
- Name a merge or rebase that it reports as under way, with the command to continue or abort
  it: that is not a clean state

### 3. Check for Stashed Work

Parse `git stash list`:

- List any stashes with dates/descriptions
- Highlight recent stashes (< 24 hours)

### 4. Get Last Session Context

Read `HANDOFF.md` and extract:

- Last session date
- Last work completed
- Last next action

### 5. Display Recovery Report

```
===================================================================
  SESSION RECOVERY CHECK
===================================================================

GIT STATE
---------------------------------------------------------------------
Branch: [current branch]
Last Commits: [hash] [message], one per line
[If there are other worktrees]:
Worktree [path] [branch]: [N] uncommitted files, one line for each worktree

[If uncommitted work]:
WARNING: UNCOMMITTED CHANGES FOUND
   Modified:  [N] files
   Staged:    [N] files
   Untracked: [N] files

   Run: git status   (to see details)
   Run: /checkpoint  (to save work)
   Run: /commit (for proper commit)

[If clean]:
Working tree clean - no uncommitted changes

STASHED WORK
---------------------------------------------------------------------
[If stashes exist]:
WARNING: STASHED CHANGES FOUND
   [stash name]: [description] ([date])

[If no stashes]:
No stashed changes

LAST SESSION
---------------------------------------------------------------------
Date: [Last session date from HANDOFF.md]
Work Completed: [Summary]
Next Action: [What was planned; say so if a commit above did or started it]

---------------------------------------------------------------------

RECOMMENDED NEXT STEPS
---------------------------------------------------------------------
[Based on state, suggest appropriate action]:

[If uncommitted work, in the worktree that has it]:
1. Review changes: git diff HEAD
2. Save progress: /checkpoint
3. Continue work: /quickstart

[If stashed work]:
1. Restore the one you need, and keep the stash: git stash apply '[stash name]'
2. Review changes: git status
3. Continue work: /quickstart

[If clean, the other worktrees too]:
1. Continue work: /quickstart

===================================================================
```

## Principles

- **Non-destructive**: Read-only checks, no modifications
