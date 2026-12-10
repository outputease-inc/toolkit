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

## What you get

Every scaffold ships with:

- **Strict TypeScript.** ES2022 target, `noUncheckedIndexedAccess`, isolated modules, the works.
- **Biome v2.** Lint and format in one tool. No ESLint, no Prettier, no config sprawl.
- **A working AI-assisted dev loop.** One neutral `.agents/` source generates native config for Claude Code, Codex, OpenCode, and Gemini, plus Cursor, GitHub Copilot, and Windsurf. `.claude/` skills, agents, and slash commands come pre-wired for Claude Code.
- **Spec-Kit ready.** `.specify/` workflow templates for spec-driven development (`/speckit-specify`, `/speckit-plan`, `/speckit-tasks`, `/speckit-implement`).
- **Tested defaults.** Sample tests that actually pass (Bun's test runner on Bun, Vitest on npm, pnpm, and yarn) and CI hooks that actually run.
- **A `.outputease` marker.** Lets `outputease update` non-destructively refresh tooling on existing projects, so today's scaffold doesn't become tomorrow's bit-rot.

## Demo

```text
$ bunx @outputease/toolkit init

  ◆  OutputEase Toolkit

  ?  What are you building?  ›  Web App
  ●  Which framework? Next.js
  ●  Styling approach? Tailwind CSS
  ?  Runtime environment?    ›  Bun
  ?  Backend provider?       ›  Supabase
  ?  Project name?           ›  my-app
  ?  Which agents should this project target?  ›  claude, codex, opencode
  ?  Optional Claude plugins? (space to select, enter to skip)  ›  superpowers
  ?  Set up spec-kit for spec-driven development?  ›  Yes
  ?  Project scope?          ›  Standalone app

  ✓  spec-kit initialized

  Created 185 files in ./my-app
  Done in 2.4s

  Next steps:
    cd my-app
    bun install
    bash scripts/install-claude-plugins.sh
    bun run dev

  spec-kit ready. Start a feature from your agent with: /speckit-specify <what to build>
```

## Presets

Skip the prompts with `--preset`:

| Preset         | Stack                                                     |
| -------------- | --------------------------------------------------------- |
| `web-app`      | Next.js 16, React 19, Tailwind v4                         |
| `content-site` | Astro 7, Tailwind v4                                      |
| `mobile-app`   | Capacitor 8, Vite, React, Tailwind v4                     |
| `desktop-app`  | Tauri 2, Vite, React, Tailwind v4                         |
| `cli-tool`     | Bun, TypeScript, Commander                                |
| `library`      | TypeScript library built with tsc, with type declarations |

```bash
outputease init my-app --preset web-app
```

## Why this exists

### Senior-engineer defaults.

The toolkit encodes the choices a senior engineer would make if they were starting your project fresh. Strict typing, one formatter, one lint tool, one test runner, one package manager. Fewer arguments, better defaults.

### AI-first, fit-for-purpose.

AI assistance is built in from the first commit. `.claude/` is not bolted on later; it ships with skills, agents, and slash commands tuned for the stack you picked. The AI knows your conventions because the toolkit wrote them.

### No abstraction tax.

Every file in the scaffold is a file you would have written anyway. No proprietary runtime, no hidden config layer, no framework-on-a-framework. You can leave the toolkit behind at any time and the project keeps working.

## Commands

```bash
outputease init [name]   # Scaffold a new project interactively or from a preset
outputease update        # Refresh the toolkit's agent files in an existing scaffolded project and offer to refresh spec-kit
outputease upgrade       # Update the globally-installed outputease CLI to the latest published version
outputease speckit       # Install, refresh, or verify spec-kit (github/spec-kit) in this project
outputease validate      # Check a toolkit dataset (dev-stacks, agent-stacks, or agent-targets) against its schema and cross-field rules
outputease agents        # Generate, check, apply, and migrate agent configuration from the neutral source
```

`outputease init` walks you through project type, runtime, backend, and which AI agents to target, then emits a fully-configured project. `--scope workspace-app` and `--scope workspace-package` scaffold into an existing monorepo instead. Presets bypass prompts and target Claude Code unless you pass `--agents` or `--no-claude`.

`outputease update` reads the `.outputease` marker file at your project root, rebuilds what your scaffold would write with the toolkit you have installed, and refreshes the agent files it wrote: `.claude/` and `.mcp.json`, or, in a project with a `.agents/` source, the toolkit's skills and targets under `.agents/`, from which it then regenerates every agent's config. Untouched files refresh without asking. A file you edited or deleted stays as you left it, and update asks about it only when the toolkit's template for it changed too (overwrite / skip / view diff; `--yes` keeps your version). When the project has spec-kit, update then offers to refresh it, which `outputease speckit refresh` also does (`--yes` declines that offer). It reads no templates from the network. Projects scaffolded before 0.5.0 carry no record of what was written, so their first update treats every changed file as an edit and adds back any file that is missing.

`outputease upgrade` updates the CLI binary itself, and with it the templates `update` reads: run `upgrade`, then `update`, to bring a project forward.

`outputease speckit <init|refresh|verify>` installs spec-kit, re-applies every OutputEase customization at the pinned ref, or reports each site's state without writing anything.

`outputease agents <generate|check|apply|migrate>` regenerates every agent's native config from the neutral `.agents/` source. Run it after you edit `.agents/`.

Full flag reference: `outputease --help`.

## Programmatic API

The toolkit also exports its dataset validators and loaders. Useful if you're building tooling on top of the dev-stacks, agent-stacks, or agent-targets catalogs. The exports are TypeScript source with no build step, so import them from Bun 1.3.3 or later; Node does not load TypeScript from `node_modules`.

```ts
import {
  loadDevStacks,
  loadAgentStacks,
  loadAgentTargets,
  validateDevStacks,
  validateAgentStacks,
  validateAgentTargets,
} from "@outputease/toolkit";
```

Sub-path exports for direct data access: `@outputease/toolkit/dev-stacks`, `@outputease/toolkit/agent-stacks`, `@outputease/toolkit/agent-targets`, and `@outputease/toolkit/facts`, which reports what the package itself contains (CLI commands, presets with their resolved stacks, shipped skills, hooks, subagents, and agent targets) so a consumer can read it instead of restating it.

The validators also run from the CLI: `outputease validate dev-stacks`, `outputease validate agent-stacks`, or `outputease validate agent-targets`, each with an optional path to your own copy.

## Contributing

PRs are welcome. Note the mirror's release model: canonical development happens in a private monorepo, accepted PRs are cherry-picked upstream, and they appear here as part of the next release's squashed commit. Read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening one.

Security reports: `security@outputease.com`. See [SECURITY.md](./SECURITY.md).

## License

MIT. See [LICENSE](./LICENSE).

---

<div align="center">
  <sub>Built by <a href="https://outputease.com">OutputEase</a>. Advocates of Higher Achievement and Better Living.</sub>
</div>
