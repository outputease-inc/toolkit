# Codex Workflow Guide

Codex is a supported primary agent for OutputEase toolkit projects. Use the same neutral source of truth as other agents: `AGENTS.md`, `.agents/`, `.specify/`, and emitted MCP config.

## Capability resolution

Before declaring a skill, plugin, connector, or tool unavailable, check the exact user-provided path, active tools and `tool_search` where applicable, repo-local `.agents` / `.codex` / `.specify` sources, and any plugin cache path referenced by `AGENTS.md` or the user. Repo-local search alone is not authoritative for installed plugin skills.

If a `SKILL.md` is readable but no Codex `Skill` tool is exposed, use the degraded path: read the file and apply it directly. Distinguish "not directly callable" from "unavailable."

## Guards

Three hooks in `.codex/hooks/` look at a call before it runs, and refuse it when it touches what an agent should leave alone:

- `protect-sensitive.js` refuses to read or edit a file that holds secrets (`.env*`, keys, credentials, cloud state), and to edit a lock file.
- `protect-sensitive-bash.js` refuses the usual shell commands that read, search or copy such a file, such as `cat`, `grep` and `cp`. It does not catch every one. `ls` stays allowed. It also refuses a push, a pull request or a merge of one that Codex would not ask you about.
- `protect-generated.js` refuses to edit a file that is listed in `.agents/generated.manifest.json`. Edit its source in `.agents/`, then run the `agents:generate` script. When that list is larger than 5 MB, would take too much memory, or is no plain file, it refuses every edit, and says how to put the list right.

Codex asks you to trust this project and each of its hooks. Until you do, its guards do not run. A guard that cannot start lets the call pass. That is so without Node.js, and where this project is not the top folder of its git repository, because Codex looks for the guards there.

In a trusted project, `.codex/rules/push-consent.rules` makes Codex ask before a `git push`, a `gh pr create` and a `gh pr merge`. The rule sees only a command that starts with those words, in a line of plain words. It does not see `git push 2>&1`, `git -C . push` or `timeout 60 git push`, so `protect-sensitive-bash.js` refuses them and says how to write the line so that Codex asks. Neither of the two sees a push or a merge that a script or another command makes by itself (`gh repo create --push`, `gh api`), an alias of git, a line where `git`, `push` or the whole command comes from a variable (`$GIT push`), text that is typed into a shell that already runs, or a line that Codex runs on Windows in `cmd` or bash instead of PowerShell.

The question goes to you while `.codex/config.toml` has `approvals_reviewer = "user"`. Without that line, Codex 0.180.0 and later can have an AI model answer it. If you choose "Approve for me" in Codex, that model answers again. `agents generate` always writes the line, so it has no source in `.agents/` to change.

Send a patch through the `apply_patch` tool. In a shell command it is read only in one form: `apply_patch <<'EOF'` alone on the first line, one patch, then `EOF` alone on the last. Run that command in the session's folder, with paths from there: a guard is not told when a command runs in another one. Any other shell command that names `apply_patch` is refused.

A refusal is a stop sign, not a suggestion: do not work around it with shell redirection or a copied file. If a guard misfires on a legitimate file, fix the pattern in `.agents/targets/codex/hooks/` and regenerate.

## Subagents

`.codex/agents/` holds `accessibility-reviewer`, `dependency-auditor`, `i18n-reviewer` and `test-writer`. Hand work to one by its name, when the user asks for it or a skill names it. Codex loads them once this project is trusted.

A subagent has the permissions of your session. The three reviewers are told to edit nothing, but no setting holds them to it.

## Superpowers process skills

The superpowers plugin is optional (type `/plugins`, then use Install Plugin on Superpowers).
When it is installed, follow `superpowers:brainstorming`, `superpowers:systematic-debugging`, and
the rest of the Process Skill Routing table even when Codex does not surface those skills as
directly callable.

In that degraded path, read `using-superpowers/SKILL.md` from the installed plugin cache first,
then read the specific process `SKILL.md` and follow it manually. Do not call a readable
superpowers skill unavailable just because it is missing from the active skill registry.

When the plugin is not installed, that is not a blocker: follow the same discipline manually —
design before building, plan before executing, root-cause before fixing, evidence before "done".

## Session lifecycle

- Quickstart: read `.agents/skills/quickstart/SKILL.md`, then treat trailing text as the skill arguments. It also shows what a crashed session left behind.
- Commit: read `.agents/skills/commit/SKILL.md`, then treat trailing text as the skill arguments. `wip` as the first word saves unfinished work.
- Dev check: read `.agents/skills/dev-check/SKILL.md`, then run the project validation it specifies.
- Session end: read `.agents/skills/session-end/SKILL.md`, then perform the closeout steps that are available in Codex. State any Claude-only action that cannot run.

## Idea, context, review, and recovery

- Capture: read `.agents/skills/capture/SKILL.md`, then treat trailing text as the idea or note to capture.
- Develop idea: read `.agents/skills/develop-idea/SKILL.md`, then treat trailing text as the idea context.
- Security review: read `.agents/skills/security-review/SKILL.md`, then treat trailing text as the scope.

## Spec-kit

When a project has spec-kit, its workflow files are `speckit-*` skills in `.codex/skills/` or `.agents/skills/`. Read the relevant `SKILL.md`, use trailing text as `$ARGUMENTS`, and follow `.specify/` as the source of truth for specs, plans, tasks, and archives.

Required Codex spec-kit workflows:

- `speckit-specify`
- `speckit-clarify`
- `speckit-plan`
- `speckit-tasks`
- `speckit-implement`
- `speckit-converge`
- `speckit-analyze`
- `speckit-checklist`
- `speckit-constitution`
- `speckit-archive`
- `speckit-git-feature`
- `speckit-git-commit`
- `speckit-git-remote`
- `speckit-git-validate`
- `speckit-git-initialize`

## Update and upgrade

- `outputease update` rebuilds the toolkit's files under `.agents/skills` and `.agents/targets` from the toolkit installed on your machine, and regenerates each agent's config. It downloads no templates: run `outputease upgrade` first for newer ones.
- Your text in `.agents/instructions/` and your servers in `.agents/mcp/` are never changed.
- A file you edited, or deleted in `.agents/`, stays as you left it. Update asks about it only when there is a newer version of it too, and keeps yours with `--yes` or outside a terminal.
- A generated file that you deleted is written again. To be rid of it, delete its source in `.agents/` too.
- Do not hand-edit `.codex`, `.claude`, `.gemini`, `.opencode` or `AGENTS.md`: they are generated. Change the source in `.agents/`, then run the `agents:generate` script.
- `outputease upgrade` updates the toolkit itself, or prints the command that does. `outputease speckit refresh` updates spec-kit.

## Argument handling

Claude command wrappers substitute `$ARGUMENTS`. In Codex, pass the same value as trailing text after the skill name or request. Treat that trailing text as `$ARGUMENTS`.

## Claude-only enhancements

Hookify nudges, Claude plugin installs and `.claude/settings.json` remain Claude-owned enhancements. Do not silently skip those steps; state the unavailable Claude-only action and use the Codex-native fallback in the skill.
