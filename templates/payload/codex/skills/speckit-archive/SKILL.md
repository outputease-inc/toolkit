---
name: speckit-archive
description: Archive a finished spec directory from specs/ to archive/specs/ with verification gates and reference-safe link rewriting. Invoke only when the user runs /speckit-archive explicitly or when /session-end's archival check hands off to it - never spontaneously.
allowed-tools: Read Glob Grep Edit AskUserQuestion Skill Bash(git status *) Bash(git add *) Bash(git commit *) Bash(mkdir -p archive/specs) Bash(git mv specs/*) Bash(bun run agents:generate) Bash(npm run agents:generate) Bash(pnpm run agents:generate) Bash(yarn agents:generate) Bash(bun run agents:check) Bash(npm run agents:check) Bash(pnpm run agents:check) Bash(yarn agents:check)
---
> Codex adapter: treat trailing text as `$ARGUMENTS`. If a step requires a Claude-only command wrapper, perform the same file and command steps directly and state the unavailable wrapper.

Archive a finished feature spec: `/speckit-archive <NNN | NNN-short-name> [--force]`

## Goal

Move a completed spec directory to `archive/specs/` as soon as the feature ships,
instead of letting it rot until a periodic documentation sweep notices. Numbering
stays safe regardless of timing - the spec-kit numbering scripts scan
`archive/specs/` too (see the LOCAL PATCH markers in `.specify/`) - so archival
is about keeping `specs/` scoped to active work.

A periodic documentation-health sweep remains the backstop for anything this
misses.

## Execution

Run a project script with the project's package manager: `bun run`, `npm run` or `pnpm run`, then
the script's name. `yarn` takes the name alone, except in `yarn run check`, because Yarn 1 has a
`check` of its own. The lockfile says which one the project uses.

### 1. Resolve the spec directory

Match the argument against `specs/NNN-*`:

- Bare number (`001`) -> glob `specs/001-*`
- Full name (`001-user-auth`) -> exact directory

Error out if no match or multiple matches. If `archive/specs/<same-dir>` already
exists, stop: name collision needs manual resolution (do NOT overwrite or merge).

### 2. Finished checks

**This is the authoritative gate.** Run all three; report each result. `--force` downgrades
failures to warnings but never skips the report. `/session-end` step 2.7 runs a looser screen
to decide whether to offer archival at all; it defers here and these checks re-run in full on
entry, however this skill was reached.

1. **Tasks complete** - `specs/<dir>/tasks.md` exists and contains zero unchecked
   boxes (`- [ ]`). A missing tasks.md counts as NOT finished (spec never reached
   implementation).
2. **Merged to the default branch** - no unmerged feature branch remains
   (`git branch --no-merged <default> --list '<NNN>-*'` is empty, remote included via
   `git branch -r --no-merged <default> --list 'origin/<NNN>-*'`, where `<default>` is the
   name of the project's default branch, usually `main`) AND
   `git status --short -- specs/<dir>` shows no uncommitted changes. Empty output counts
   only from a command that succeeded: if git reports an error (`malformed object name`
   when no branch has that name), the check did not run and the spec counts as NOT merged.
3. **Not frozen-cited** - Grep the auto-loaded core for the spec path. Read it in
   the spec-kit block in `.agents/instructions/blocks/` (`*-speckit.md`), which generates
   it, when there is one; otherwise read the project's own CLAUDE.md, or AGENTS.md
   when there is no CLAUDE.md. If the file you read annotates the spec as `frozen`,
   `superseded`, `retired`, or cites it as inherited/current context, it is a live reference, not rot.

If check 3 fails, archiving demotes a cited live reference - require `--force`
AND say exactly that in the confirmation prompt.

### 3. Confirm

AskUserQuestion summarizing the three check results and the planned move. Abort
on anything other than an explicit yes.

### 4. Execute (reference-safe, one move)

1. ONE directory move - `git mv specs/<dir> archive/specs/<dir>` - so internal
   cross-links travel together and stay valid; only EXTERNAL inbound links need
   rewriting.
   Where `archive/specs/` does not exist yet, run `mkdir -p archive/specs` first: `git mv`
   makes no folder above the new one.
2. Re-scan inbound references: Grep tracked docs AND code for the OLD path
   (`specs/<dir>`) and the bare dir name.
3. Rewrite every external inbound link to `archive/specs/<dir>` in the same
   step. Root-relative links -> direct replace; `../`-relative links -> recompute
   against the linker's location (or convert to root-relative). Skip
   `CHANGELOG.md` history entries and git-log quotes - historical text, not live
   links. A generated linker is rewritten at its source: grep
   `.agents/instructions/blocks/` for the old path and edit the block, never the
   generated output.
4. **The auto-loaded core loses the pointer rather than keeping a rewritten one.**
   The spec-kit block in `.agents/instructions/blocks/` names the spec that supplies the
   session's working context; an archived spec no longer does. Delete its
   sentence from that block - do not repoint it at `archive/specs/<dir>` - then,
   when the project defines it, run its `agents:generate` script. A list of
   pointers that are rewritten and never removed only grows. Other linkers (docs,
   specs, reference material) are rewritten per step 3; only the auto-loaded core is
   pruned.

   **In a project without that folder** there is no block to edit. That is a workflow
   project (its `.outputease` record has a `workflow` entry) or an app project for Claude
   Code alone. The pointer, if the project cites the spec at all, is in its own CLAUDE.md or
   AGENTS.md, and any change to either file, step 3's link rewrites included, asks first.
   Show the lines you would add, change, or remove, and edit only after a yes; a no writes
   nothing. Edit the project's own CLAUDE.md, or AGENTS.md when that is the only one, and
   never create a CLAUDE.md. With neither file, offer to create an AGENTS.md, and create it
   only after a yes. Never edit the toolkit's rules file, which a workflow project has at
   `.outputease-workflow/workflow-rules.md` (Claude Code reads a copy at
   `.claude/rules/outputease-workflow.md`): `outputease update` maintains it.
5. If `.specify/feature.json` points at the archived dir, clear or repoint it.

### 5. Verify and commit

1. Grep for the old path again - zero live references (historical text excluded).
   Run the project's `agents:generate` script first if step 4 touched a block and the project
   defines it, so the generated surfaces are current before the grep judges them.
2. Commit the move plus every rewritten file with explicit paths, including the
   edited block AND the regenerated outputs:
   `chore(repo): archive spec <dir>`. Use `repo` only when `/commit`'s scope list
   allows it (there is no list, or the list contains `repo`); with a list that lacks
   it, use no scope: `chore: archive spec <dir>`.
3. Do NOT push - the session's normal push flow (`/session-end`) handles that.
   `/checkpoint` is not an option here: it commits and deliberately never pushes.

### 6. Report

```
ARCHIVED: specs/<dir> -> archive/specs/<dir>
Checks: tasks [pass|forced], merged [pass|forced], frozen-cited [clear|forced]
Links rewritten: N files ([list])
Pointer pruned from: [<block in .agents/instructions/blocks/>|CLAUDE.md|AGENTS.md] [yes|not cited|declined]
Commit: <hash>
```

On the pointer line, name the file actually checked for the pointer: the block file where it
exists, otherwise the project's own CLAUDE.md, or AGENTS.md when there is no CLAUDE.md.
`declined` means that file cites the spec and the user said no to the edit.

## If a write is blocked

This applies where the project has a generated-file manifest (`.agents/generated.manifest.json`);
in a project without one no file is generated, so this does not arise.

The guard for generated files blocks any edit to a file in that manifest, and the
auto-loaded core is generated. Do not retry the edit and do not bypass the guard: look the
blocked path up in `.agents/generated.manifest.json` and edit the `source` it records -
for `CLAUDE.md` and `AGENTS.md` that is the owning block in
`.agents/instructions/blocks/`, identified by its unique `##` heading - then, when the
project defines them, run its `agents:generate` script and re-check with its `agents:check` script.
