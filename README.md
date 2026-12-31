<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/logo-light.svg">
  <img alt="OutputEase" src="./assets/logo-dark.svg" width="360">
</picture>

### *Scaffold AI-ready projects in one command.*

**A batteries-included CLI for the project you'd otherwise spend two days configuring by hand.**
Strict TypeScript, Biome v2, a wired-up `.claude/` workspace, and the rest of the boilerplate, ready to ship.

<p>
  <a href="https://www.npmjs.com/package/@outputease/toolkit"><img alt="npm version" src="https://img.shields.io/npm/v/@outputease/toolkit?style=flat-square&color=A99BF9&logo=npm&logoColor=white&label=npm"></a>
  <a href="https://www.npmjs.com/package/@outputease/toolkit"><img alt="npm downloads" src="https://img.shields.io/npm/dm/@outputease/toolkit?style=flat-square&color=7FD8FF&logo=npm&logoColor=white&label=downloads"></a>
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-FDD468?style=flat-square"></a>
  <a href="https://bun.sh"><img alt="Built with Bun" src="https://img.shields.io/badge/built_with-Bun-F9B09D?style=flat-square&logo=bun&logoColor=white"></a>
</p>

<sub><em>Public mirror. Canonical development lives in a private monorepo, and releases ship here as squash-snapshots. See <a href="./CONTRIBUTING.md">CONTRIBUTING.md</a> before opening a PR.</em></sub>

</div>

---

## Quick start

```bash
bunx @outputease/toolkit init
```

That's it. Answer a handful of prompts, and the toolkit emits a fully-configured project with tests, lint, format, and an AI-assisted dev workflow already wired up.

Already have a project? Run `bunx @outputease/toolkit workflow` in it to add [only the workflow](#only-the-workflow-in-any-project), in any language.

<details>
<summary>Other install paths</summary>

```bash
# Global install
bun add -g @outputease/toolkit
outputease init

# Curl-pipe-sh (installs bun if missing, then the toolkit)
curl -fsSL https://toolkit.outputease.com/install.sh | sh
outputease init

# npm equivalents
npx @outputease/toolkit init
npm install -g @outputease/toolkit
```

</details>

The installed `outputease` command and the `curl` line need Node.js, and `bunx` starts without it. A project needs it in any case, because its safety hooks and its commit check run on it: version 24 or later for a project that `init` makes, and 20 or later for one that has only the workflow.

## What you get

Every app, site, CLI tool, and library it scaffolds ships with:

- **Strict TypeScript.** Strict mode and isolated modules, from the first file.
- **Biome v2.** Lint and format in one tool. No ESLint, no Prettier, no config sprawl.
- **A working AI-assisted dev loop.** For Claude Code, `.claude/` skills, agents, and slash commands come pre-wired. Pick any other agent, alone or beside it, and one neutral `.agents/` source generates each one's native config: Claude Code, Codex, OpenCode, Gemini / Antigravity, Grok Build, and GitHub Copilot.
- **Spec-Kit ready.** `.specify/` workflow templates for spec-driven development (`/speckit-specify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement`, `/speckit-converge`).
- **Tested defaults.** Sample tests that actually pass (Bun's test runner on Bun, Vitest on npm, pnpm, and yarn) and CI hooks that actually run.
- **A `.outputease` marker.** Lets `outputease update` non-destructively refresh tooling on existing projects, so today's scaffold doesn't become tomorrow's bit-rot.

## Demo

```text
$ bunx @outputease/toolkit init my-app

  ┌  OutputEase Toolkit

  ?  What are you building?  ›  Web App
  ●  Which framework? Next.js
  ●  Styling approach? Tailwind CSS
  ?  Runtime environment?    ›  Bun
  ?  Backend provider?       ›  Supabase
  ?  Which agents should this project target?  ›  Claude Code, Codex, OpenCode, Grok Build
  ?  Optional Claude plugins? (space to select, enter to skip)  ›  superpowers, coderabbit, figma
  ●  spec-kit 1.5.1 is downloaded from GitHub, and uv puts its specify command on this machine.
  ?  Set up spec-kit for spec-driven development?  ›  Yes
  ?  Project scope?          ›  Standalone app

  ◇  Setting up spec-kit...
  ◇  spec-kit initialized

  Created 146 files in ./my-app

  Made a git repository on branch main, with a first commit

  Next steps:
    cd my-app
    bun install
    bash scripts/install-claude-plugins.sh
      Installs this project's Claude Code plugins, for this project only.
    bun run dev

  Codex asks you to trust this project and each of its hooks. Until you do, its guards do not run.
  Change agent rules in .agents/, then run `bun run agents:generate`.

  First time here? In your agent, run `/first-run` (in Codex, `$first-run`).
  In Grok Build, ask your agent to follow `.agents/skills/first-run/SKILL.md`.
  First-run setup helps you with env vars and MCP servers, and checks that the project starts.

  spec-kit ready. Start a feature from your agent with: /speckit-specify <what to build>

  └  Done! Created my-app in ./my-app
```

## Presets

Skip the prompts with `--preset`, as in `outputease init my-app --preset web-app`:

| Preset               | Stack                                                     |
| -------------------- | --------------------------------------------------------- |
| `web-app`            | Next.js 16, React 19, Tailwind v4                         |
| `web-app-supabase`   | The same, with Supabase                                   |
| `web-app-standalone` | The same, with Neon and Better Auth                       |
| `web-app-node`       | The same, on Node.js with pnpm and Vitest                 |
| `content-site`       | Astro 7, Tailwind v4                                      |
| `mobile-app`         | Capacitor 8, Vite, React, Tailwind v4                     |
| `desktop-app`        | Tauri 2, Vite, React, Tailwind v4                         |
| `cli-tool`           | Bun, TypeScript, Commander                                |
| `library`            | TypeScript library built with tsc, with type declarations |

## Only the workflow, in any project

`outputease workflow` sets up the agent workflow and nothing else: no package manifest, no TypeScript, no framework. Run it in a repository you already have, in any language, or name a new folder:

```bash
outputease workflow            # in the current repository
outputease workflow my-notes   # in a new folder
```

Choosing **Just the workflow** in `outputease init` does the same in a folder that you name, inside the current one.

It asks which agents will work there (Claude Code, Codex, OpenCode) and whether to use spec-kit, shows you what it is about to write, and starts once you agree. You get:

- **Working rules**, where each agent reads them: how a session starts and ends, how work is committed, and what an agent may do without asking.
- **Skills** such as `/quickstart`, `/dev-check`, `/commit`, and `/session-end`, with a `HANDOFF.md` and a `TODO.md` that carry the work from one session to the next.
- **Safety hooks** that refuse the usual ways an agent opens `.env` files and other secrets, such as its read tool and `cat`. They guard against accidents and do not catch every command. An agent also asks you before `git push`, `gh pr create` and `gh pr merge`. Other ways to push or merge can get past that: [Hooks in a project](#hooks-in-a-project) names the usual ones. If the project already has an `opencode.json` at its top, the setup leaves that file alone and prints the lines that make OpenCode ask.
- **A commit check** that refuses a message which is not in the [Conventional Commits](https://www.conventionalcommits.org/) form. It needs no packages. Where you already have a hook manager, a `commit-msg` hook, a `core.hooksPath` setting, or commitlint, it changes nothing there and prints the lines for you to add. In a hooks folder that other repositories use too, the line does nothing until you turn it on, once in each clone, with a command that it also prints.
- **Spec-kit**, if you want it. This downloads its pinned release from GitHub and puts its `specify` command on your machine, in place of any other version.

What is yours stays yours. A file that is already there is kept, a settings file or a `.gitignore` gets the toolkit's entries beside your own, and no `CLAUDE.md` or `AGENTS.md` is written.

**In every clone**, the hooks and the commit check need git and Node.js 20 or later. Git does not copy its hooks, so run `/first-run` once in each new clone (`$first-run` in Codex).

**To change the setup**, run the command again. `--agents` is the whole list, as in `--agents claude,codex`, and `--speckit` adds spec-kit. Nothing is removed: for an agent you leave out, it lists what you can delete yourself. `outputease update` brings the toolkit's files up to date and keeps your edits.

Run `outputease upgrade` before you use `outputease agents` or `outputease speckit` in a workflow project. Versions up to 0.6.1 do not recognize one, and can write over its files.

## Why this exists

### Senior-engineer defaults.

The toolkit encodes the choices a senior engineer would make if they were starting your project fresh. Strict typing, one formatter, one lint tool, one test runner, one package manager. Fewer arguments, better defaults.

### AI-first, fit-for-purpose.

In a project the toolkit scaffolds, AI assistance is built in from the first commit. There, `.claude/` is not bolted on later; it ships with skills, agents, and slash commands, beside rules that name your project's own commands. The AI knows your conventions because the toolkit wrote them.

### No abstraction tax.

Every file in the scaffold is a file you would have written anyway. No proprietary runtime, no hidden config layer, no framework-on-a-framework. You can leave the toolkit behind at any time and the project keeps working.

## Commands

```bash
outputease init [name]     # Scaffold a new project interactively or from a preset
outputease workflow [dir]  # Set up only the agent workflow (rules, skills, safety hooks, and a commit check) in a project of any language, or change that setup
outputease update          # Refresh the toolkit's agent files in an existing scaffolded project and offer to refresh spec-kit
outputease upgrade         # Update a CLI that Bun installed globally to the latest version, or print the command for any other install, such as a project's own copy
outputease speckit         # Install, refresh, or verify spec-kit (github/spec-kit) in this project
outputease validate        # Check the toolkit's datasets, or your own copy of one, against their schema and cross-field rules
outputease agents          # Generate, check, apply, and migrate agent configuration from the neutral source
```

`outputease init` walks you through project type, runtime, backend, and which AI agents to target, such as Claude Code, Codex, OpenCode, and Gemini, then emits a fully-configured project. It makes a git repository there on branch `main`, with a first commit, unless the folder is in a repository already. If the folder had files of yours, or git does not know your name and email yet, the commit is left to you. `--no-git` leaves out both.

Presets bypass prompts and target Claude Code unless you pass `--agents` or `--no-claude`:

```bash
outputease init my-app --preset web-app
outputease init my-site --preset content-site
outputease init my-cli --preset cli-tool
```

A preset also sets up spec-kit, unless it adds to an existing monorepo. It installs uv for it where that is missing (in a terminal it asks first) and puts the `specify` command on your machine, in place of any other version. `--no-speckit` leaves all of that out. A script that runs in a terminal can answer the question beforehand, with `--uv` or `--no-speckit`.

`--scope workspace-app` and `--scope workspace-package` scaffold into an existing monorepo instead of creating a standalone project. With agents, that also puts the secret scan of their skills in the monorepo's own folder, once for all of its members. `init` refuses a folder that is a link out of the one you are in.

`outputease update` and `outputease upgrade` have a section of their own, [Updating a project](#updating-a-project).

`outputease speckit <init|refresh|verify>` installs spec-kit, brings it to the release that this toolkit is tested with, or checks the toolkit's changes to it without writing anything. Before `init` and `refresh` install anything, they say what they put on your machine, and which `specify` command is replaced there.

`outputease validate` checks the toolkit's three datasets. With a name and a path it checks your own copy of one, as in `outputease validate dev-stacks ./dev-stacks.json`.

`outputease agents` is for a project with a `.agents/` source, which `init` writes when you pick any agent besides Claude Code. Each agent's own files are generated from it. One of them is in that folder too: `mcp_config.json`, from which Antigravity takes its MCP servers.

- `outputease agents generate` writes those files again. Run it after you edit `.agents/`. It replaces an edit made in a generated file, and names the file. After an upgrade, run `outputease update` first: it keeps such edits, and also a file of your own that stands where the newer toolkit generates one.
- `outputease agents check` writes nothing. It names each file that is not as the source has it, and then ends with exit code 1, so CI can run it.
- `outputease agents apply --targets codex` adds the project's MCP servers to your own settings for Codex, outside the project. It names every server, what it starts or opens, and which of your environment variables it gets. In a project that somebody else wrote, look at that with `--dry-run` first. A server of yours that has the same name stays, unless you add `--replace`.
- `outputease agents migrate` gives a project for Claude Code alone a `.agents/` source, once. The project has to be in git. It also writes the files for Codex, Gemini CLI, and OpenCode, but no guards: run `outputease update` after it, which adds the guards for Codex and OpenCode. If an older toolkit made the project, run update before it too. Nothing is changed while git ignores a file that would move, or while a file of your own, such as an `AGENTS.md`, stands where one would be generated.

A workflow-only project has no such source: there, `outputease update` is what keeps its agent files current.

Flags of each command: `outputease <command> --help`, for example `outputease workflow --help`.

## Hooks in a project

For Claude Code, the project has hooks that refuse the usual ways to read secret files, format what the agent edits, and, at the end of a turn, check the types of each package where it edited a file. An error that the edit causes in another package shows in the `typecheck` script and in `/dev-check`. For Codex and OpenCode it has the guards alone, for secret files and for the files generated from `.agents/`. Gemini / Antigravity, Grok Build, and GitHub Copilot get no guards. Codex starts hooks outside its sandbox, so none of them starts a program of your project.

The hooks of Claude Code and Codex run on Node.js, in a Bun project too. In Claude Code, a guard that cannot start refuses the call. So without Node.js, or with a file in `.claude/hooks/` missing or broken, reads, edits, and shell commands stop with `blocking because onFailure is "block"`. Repair it in a terminal of your own, because the agent's shell is refused too: install Node.js and start Claude Code again from a new terminal, or bring the files back with `git restore .claude/hooks`. This takes Claude Code 2.1.295 or later. An older one lets the call pass, and before 2.1.139 the guards do not run at all. `init` and `update` look at the Claude Code on your machine and say so when it is too old. Codex lets the call pass, and it runs no hook until you trust the project and each of its hooks. A workflow-only project has only the guards for secret files, and those behave the same way.

Start Claude Code in the project's top folder. It reads the hooks and the permissions only from the folder that it starts in: in one below, no guard runs, and no rule asks before a push. Codex looks for its guards from the top folder of the git repository, so they run only where that is the project's own. The skills look for their secret scan, `.outputease-workflow/secret-scan.cjs`, from there too. Where a project is not at the top, `init` and `update` say so. In OpenCode, the guards run in every folder of the project.

Claude Code and OpenCode ask before a push, a pull request or a merge of one, also where options stand in the middle, as in `git -C ../other push`. They go by the text of the command, so some forms get past both of them: a push inside `bash -c` or `eval`, one that a script makes, one behind a program such as `docker exec` or `npx`, one where a git alias or a variable stands for `git` or `push`, and other commands that push, or open or merge a pull request, such as `git subtree push`, `gh repo create --push` and `gh api`.

OpenCode misses more. With something in front of the command, it asks only about a plain `git push`, `gh pr create` or `gh pr merge`, and only behind `timeout`, `sudo` or `env` with a variable, behind a variable that starts with `GIT_` for the push, and behind one that starts with `GH_` for the other two. OpenCode 1 can also miss a plain push in a script of a few lines.

Now and then a harmless command brings up the question, such as `git -C ../other stash push`, and in Claude Code also `git -C ../other log | grep push`.

In a project that you trust, Codex asks before a push, a pull request or a merge of one. It sees only a command that starts with `git push`, `gh pr create` or `gh pr merge`, on a line without extras such as `2>&1`. Where an agent writes one in another way, a guard refuses it and tells the agent to send it plainly, so that Codex asks. That guard runs once you trust the project's hooks. Neither sees a push or a merge that a script or another command makes, such as `gh repo create --push` or `gh api`, or one where a git alias or a variable stands for `git` or `push`.

Since Codex 0.180.0 an AI model can answer such a question in your place, so the project's `.codex/config.toml` says that you do: `approvals_reviewer = "user"`. That goes for everything Codex asks there. If you choose "Approve for me" in Codex, the model answers again. With `codex exec` nobody can answer, so the push is refused. A project from toolkit 0.7.0 or older gets the line with `outputease update`. Where you edited that file yourself, the update can leave the line to you, and then says so.

## Updating a project

```bash
outputease upgrade   # the CLI, and with it the templates
outputease update    # the project you are in
```

If `outputease` is not installed on your machine, run `bunx @outputease/toolkit@latest update` in the project instead (`npx` in an npm project). Without `@latest`, the project's own older copy runs.

`outputease upgrade` updates a CLI that Bun installed globally. For any other install, a project's own copy included, it prints the command to use and changes nothing. A project stays as it is until you run `outputease update` in it.

`outputease update` reads the `.outputease` file at the project root and builds the project's agent files again with the toolkit you have installed. It reads no templates from the network. In a project for Claude Code alone, the files are `.claude/` and `.mcp.json`. With any other agent, alone or beside it, they are the toolkit's skills and agent files under `.agents/`, and all that is generated from that folder. In both, the secret scan in `.outputease-workflow/` belongs to them. Your rules and MCP servers in `.agents/` stay as they are, and so does the `CLAUDE.md` of a project for Claude Code alone. When the settings of Claude Code are refreshed, the list of what may run without asking stays the one that your project has.

- **A file you did not change** is refreshed without asking.
- **A file you edited** stays as you left it, generated files such as `CLAUDE.md` and `AGENTS.md` included. Update asks about it only when there is a newer version of it too, and you can overwrite it, skip it, or view the diff. With `--yes`, or without a terminal, it keeps yours. The summary names each file it kept that has a newer version.
- **A file you deleted** stays deleted, and update asks about it in the same way. A generated file is the exception: it is written again, unless its source in `.agents/` is gone too (for a skill, its whole folder). Three files come back as well, because others do not work without them: the `package.json` beside the hooks that your project starts, the `agents/openai.yaml` of a skill that only you can start, and `.outputease-workflow/secret-scan.cjs`, the secret scan of three skills. When you delete one of Claude Code's hooks, update also takes it out of the settings file, unless you edited that, and puts it back once the hook is there again.
- **A file the toolkit no longer ships** stays in your project. Update names it once, and you can delete it. One that you had edited is marked there, so that you can first move out what you want to keep. When another skill does the work of one that is gone, update names that skill, and which of your own files to look in for the old name.

For an edit in a generated file, the summary also names the place in `.agents/` where the change belongs. Until you move it there, `outputease agents check` reports the file, and `outputease agents generate` replaces it.

The files are written as one batch. When one of them cannot be written, when a file changes while a question is open, or when you press Ctrl+C before all are written, nothing is updated and every file is as you had it. In a workflow-only project a stopped update is not undone: the next one finishes it.

Update also says what is left for you to do. When the project's own copy of the toolkit is too old for what was just written, it prints the command that raises it, because scripts and CI use that copy. When you keep Claude Code settings whose guards let a call pass where they cannot start, it says how to get the newer hooks without losing your own changes. In a project with a `.agents/` source it says, as `outputease agents generate` does, which files of a skill Claude Code gets no copy of, which variable of an MCP server an agent does not get, and where a token stands as plain text.

When the project has spec-kit, update offers in a terminal to bring that to the release this toolkit is tested with. `outputease speckit refresh` does the same at any time. Your edits in files generated from `.agents/` stay, but spec-kit's own skills, commands, templates, and scripts are written again. Each of those that you had changed is named, and only git brings the change back. The constitution stays as it is.

Projects scaffolded before 0.5.0 carry no record of what was written. So their first update treats every changed file as an edit and adds back any file that is missing. And update cannot name what the toolkit had dropped by then: look for the skills `/continue`, `/load-context`, `/new-component`, `/gen-test`, and `/checkpoint`, and delete them yourself. `/quickstart` now does what `/continue` did, and `/commit wip` what `/checkpoint` did. If update kept your own `/quickstart` or `/commit`, take the newer one first.

A project from before 0.7.0 has its commit check in the `simple-git-hooks` entry of `package.json`. With that entry an install deletes every other git hook, and in a folder of a larger repository the hooks of that one. So update adds a `.simple-git-hooks.cjs`, which is read in place of the entry and leaves other hooks alone. An entry that you changed stays in use, and update says what to do about it.

In a workflow-only project, update refreshes the toolkit's own files, the entries it added to yours, and the commit check in this clone. A spec-kit that was there before the workflow is left alone, by `update` and by `outputease speckit`.

## Programmatic API

```ts
import {
  loadAgentStacks,
  loadAgentTargets,
  loadDevStacks,
  validateAgentStacks,
  validateAgentTargets,
  validateDevStacks,
} from "@outputease/toolkit";

const { hasErrors, structuralErrors, crossFieldIssues } = validateDevStacks("dev-stacks.json");
```

The loaders give you the toolkit's own datasets, and the validators check a file of yours. For data that breaks the rules a validator returns a result: `structuralErrors` has what does not fit the schema, and `crossFieldIssues` has what breaks a rule across fields, which it looks for once the schema fits. It throws only when the file cannot be read or is not JSON.

The exports are TypeScript source with no build step, so import them from Bun 1.3.3 or later; Node does not load TypeScript from `node_modules`.

Each dataset also has an entry of its own, with no CLI in the import graph: `@outputease/toolkit/dev-stacks`, `@outputease/toolkit/agent-stacks`, and `@outputease/toolkit/agent-targets`.

What the package contains is data too, so a page or a script can read it instead of restating it: the CLI commands, the presets with their resolved stacks, the shipped skills, hooks, and subagents, the agent targets, the setups to choose from, a whole run of `init`, and the versions that the toolkit needs. All of that comes from `@outputease/toolkit/facts`, and not from the main entry:

```ts
import { listShippedSkills, resolveInitStack } from "@outputease/toolkit/facts";
```

The validators also run from the CLI: `outputease validate` checks all three datasets, and `outputease validate dev-stacks ./dev-stacks.json` checks your own copy of one.

## Contributing

PRs are welcome. Note the mirror's release model: canonical development happens in a private monorepo, accepted PRs are cherry-picked upstream, and they appear here as part of the next release's squashed commit. Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening one.

Security reports: `security@outputease.com`. See [SECURITY.md](./SECURITY.md).

## License

MIT. See [LICENSE](./LICENSE).

---

<div align="center">
  <sub>Built by <a href="https://outputease.com">OutputEase</a>. Advocates of Higher Achievement and Better Living.</sub>
</div>
