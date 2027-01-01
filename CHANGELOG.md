# Changelog

## 0.7.6 (2026-12-31)

This version changes what a new project starts with: a version of pnpm in which a known security hole is closed, Supabase's new keys, a "Try again" button that works on the error pages of Next.js, and better advice for mobile apps.

`outputease update` brings none of this to a project that you have, because these files belong to you. Below, each part says what you can change there by hand. The pnpm part closes a security hole, so do that one if your project uses pnpm 12.

To get the new version for your next project, run `outputease upgrade`. Where it only prints a command, as with npm and pnpm, run that one too. If `outputease` is not installed on your computer, leave this out, and in the commands below write `bunx @outputease/toolkit@latest` in place of `outputease` (`npx @outputease/toolkit@latest` in an npm project).

Some steps below end with `outputease agents generate`. If the `package.json` in the same folder has a script `agents:generate`, run that one instead, for example `bun run agents:generate`. It uses your project's own copy of the toolkit, as the check in your CI does.

### Fixed

#### pnpm 12.31.0

* A new project on pnpm now starts with pnpm 12.31.0. Before, it was 12.23.0, which has a security hole rated high: a package made for it can install other files with pnpm than npm shows ([GHSA-fjv5-c46m-mwj3](https://github.com/pnpm/pnpm/security/advisories/GHSA-fjv5-c46m-mwj3)). The hole is in 12.23 and 12.24. A project names one version of pnpm in `package.json`, and pnpm runs that one there, even if you have installed a newer one.
* **In a project that you have**, look at `packageManager` in the `package.json` in the project's top folder. If it names a pnpm 12 that is older than 12.31.0, run `pnpm self-update 12.31.0` in that folder, and then `pnpm install`. This changes `package.json` and `pnpm-lock.yaml`. Commit both, or the install in your CI fails. `README.md` and `CONTRIBUTING.md` can name the older version too, so change it there as well.
* If the file names pnpm 11 or older, do not use this command for it. pnpm 12 no longer reads some older settings, so that is a bigger step.

#### Supabase's new keys

* In a new project with Supabase, `.env.example` names the publishable key and the secret key. Before, it named the `anon` and `service_role` keys, which Supabase is deprecating in early 2027. For each value, it also says where to find it in the Supabase dashboard of today. In a Next.js project the names are `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`.
* The rules for your agent now say that the secret key skips row level security and belongs in server code only.
* **In a project that you have**, if it still uses the older keys, follow [Supabase's guide](https://supabase.com/docs/guides/getting-started/migrating-to-new-api-keys). Both kinds of keys work side by side for now. In the code of your app, you can keep the older names of the variables and change only the values. Edge Functions and database webhooks need more than that, and the guide says what.
* To tell your agent, look under "Backend" in `CLAUDE.md` and change "The service role key" to "The secret key". If your project has a folder `.agents/`, change it in the file in `.agents/instructions/blocks/` whose name ends in `backend.md` instead, and run `outputease agents generate`. If you added the app to a monorepo, do this in the folder of that app. A project from before 0.7.0 has no such part, so there is nothing to change.

#### "Try again" on the error pages of Next.js

* When a page failed on the server, the "Try again" button of `app/error.tsx` and `app/global-error.tsx` showed the same error again and never asked the server. Now it loads the page again.
* **In a project that you have**, with Next.js 16.3 or later, replace `reset` with `retry` everywhere in `app/error.tsx`, `app/global-error.tsx` and, if you have it, `app/error.test.tsx`. In a monorepo they are in `apps/web/app/`, and each Next.js app that you added has its own, as in `apps/shop/app/`.

#### Mobile apps

* **Java.** Before `init` makes a mobile app, it looks for the Java that builds the Android app. It accepted every version from 21 on, but the build with Capacitor 8 does not run on Java 25 or later. Now it accepts 21 to 24 and asks for 21. Like the build itself, it looks at `JAVA_HOME` first. The link in the message leads to version 21. This is only advice: `init` makes the project in any case.
* **Capacitor plugins.** The newest version of Capacitor's own plugins needs Capacitor 9, and a new project has 8. So adding one, such as the camera, failed with npm, and Bun, pnpm and Yarn took a version that does not fit. The `README.md` and the rules for your agent now say to add them with the tag `latest-8`, as in `@capacitor/camera@latest-8`, and what to look at for other plugins.
* **In a project that you have,** with Capacitor 8:
  * If the Android build fails on Java 25 or later, install Java 21 and set `JAVA_HOME` to it.
  * Add Capacitor's own plugins with `@latest-8`. If you added one before with Bun, pnpm or Yarn and it needs Capacitor 9, as version 9 of `@capacitor/camera` does, add it again in this way.
  * To tell your agent, look for `**Native APIs**` in `CLAUDE.md`. Leave these two words and their stars as they are, and replace the rest of that line with this: ``via plugins. With Capacitor 8, add an official plugin with the tag `latest-8`, as in `@capacitor/camera@latest-8`.``
  * If your project has a folder `.agents/`, change that line in `.agents/instructions/blocks/` instead, in the file `04-conventions.md` or `05-conventions.md`, whichever your project has. Then run `outputease agents generate`. If you added the mobile app to a monorepo, do this in the folder of that app.

## 0.7.5 (2026-12-30)

The toolkit now installs spec-kit 1.5.1. Before, it was 0.12.3, from July. Claude Code, Codex and OpenCode also ask you before they merge a pull request, and the toolkit refuses small files in a project from a stranger that were made to fill your computer's memory. If you do not use spec-kit, the first part changes nothing for you.

To update a project:

1. Run `outputease upgrade`. Where it only prints a command, as with npm and pnpm, run that one too. If `outputease` is not installed on your computer, leave this step out, and in all the commands below write `bunx @outputease/toolkit@latest` in place of `outputease` (`npx @outputease/toolkit@latest` in an npm project).
2. Run `outputease update` in the project. If the project uses spec-kit, it asks in a terminal whether to bring spec-kit to 1.5.1. Answer no, so that you can see those changes by themselves in step 5.
3. If the project has its own copy of the toolkit, raise that copy too: `npm install -D "@outputease/toolkit@^0.7.5"`, or the same with your package manager. With the older copy, the check in your CI can fail.
4. Commit all of this together, with `package.json` and the lock file if they changed.
5. If the project uses spec-kit, run `outputease speckit refresh`. Then look at `git status` and `git diff`, and commit all that it brings. That includes the new files in `.specify/`: `git diff` does not show those, and spec-kit's commands need them.

The refresh also puts version 1.5.1 of the `specify` command on your computer, in place of any other version. There is one exception: if you added only the workflow to a project that already had spec-kit, that spec-kit is yours. The refresh then changes nothing, and you bring it up to date with spec-kit's own command, `specify`.

### Added

#### Spec-kit 1.5.1

What the refresh does with your files:

* It keeps your constitution, your specs, `.specify/extensions.yml` and the settings of extensions.
* It writes spec-kit's own commands, scripts and templates again. In an app project, the toolkit names each one that you had edited, so you can get your version back from git. It now also names an edited command of an extension, and an edit in a file that the toolkit changes itself. In a project that has only the workflow, it lists all the files that it wrote and does not say which ones you had edited: look in `git diff` for lines of your own that are gone.
* If you use a preset of spec-kit, the refresh applies it again.
* In an app project: if your agent's settings file, such as `.claude/settings.json`, is a link, spec-kit no longer accepts that. The refresh then stops before it changes anything, and names the link. Put the file itself there and run it again. The same goes where one of the folders for spec-kit's commands, scripts, templates, presets or extensions is a link that leads out of the project, and for any link inside `.specify/presets/`.
* If `.specify/init-options.json` or `.specify/integration.json` is damaged, spec-kit stops and says which one. Repair the file, then run the refresh again. In a project that has only the workflow, the refresh goes on, leaves that file as it is and names it.

What is new:

* **Event hooks are off.** Spec-kit's extensions can now ask to run a script by themselves, for example each time your agent uses a tool. The toolkit writes `.specify/integration-events.yml`, which turns that off for every agent that has such hooks. To allow them for one agent, delete its two lines, then run `specify extension add <extension> --force`. If you added the extension from a folder or a web address, give that again as you did the first time, with `--force` behind it. In an app project with a folder `.agents/`, `outputease agents check` then fails, except with GitHub Copilot, and `outputease agents generate` can take the hooks out again. For Claude Code, copy `.claude/settings.json` to `.agents/targets/claude/settings.json`, then run `outputease speckit refresh`. For Codex, OpenCode, Gemini CLI and Cursor there is no good way yet.
* **GitHub Copilot gets skills.** In a new project you start with `/speckit-specify`. A project that you have now keeps its older commands, such as `/speckit.specify`, and they are updated too. VS Code runs that older kind only in its Local mode, which it plans to remove by February 2027. To move, commit your work, then run `outputease speckit refresh`, `specify integration upgrade copilot --integration-options="--skills"`, and `outputease speckit refresh` once more. If the file in `.agents/instructions/blocks/` whose name ends in `spec-driven-development.md` says that spec-kit's commands have a dot in their names, take that line out and run `outputease agents generate`.
* **`/speckit-taskstoissues` is no longer part of spec-kit.** It is in an extension now, under another name: `/speckit-github-taskstoissues`, or `/speckit.github.taskstoissues` where spec-kit's commands have a dot. To have it, run `specify extension add github` after the refresh. In an app project with Claude Code and another agent, then run `outputease speckit refresh` once more, or `outputease agents check` fails. In a project that has only the workflow, for Claude Code and Codex, copy the folder `.claude/skills/speckit-github-taskstoissues/` to `.agents/skills/`, or Codex does not get it. The older files stay in your project. The refresh names them once and says how to delete them.
* **`/speckit-constitution` changes only the constitution now.** The older one could also change spec-kit's templates in `.specify/templates/`, and docs such as your README, to match it. So the refresh can name a template as changed that you never edited yourself. Look at it in `git diff`. Mostly you do not need the older text back, because spec-kit's commands read the constitution themselves.
* **`/speckit-converge`** is in the lists of commands. It compares the code with the spec and adds the work that is missing to the tasks. In a project that has only the workflow, `outputease update` brings the new lists. In an app project, add it to your own rules. In the table of spec-kit's commands, below `/speckit-implement`, add this line:

  ```
  | `/speckit-converge` | Add the work that the code still lacks to the tasks |
  ```

  With Claude Code alone, the table is in `CLAUDE.md`. Else it is in the file in `.agents/instructions/blocks/` whose name ends in `spec-driven-development.md`: add it there, and run `outputease agents generate`. If your project has no such table, there is nothing to add.
* **Archived specs keep their numbers.** Spec-kit's script for a new feature now also holds to that when it is asked for one number: if an archived spec has it, you get the one after the highest number in use. In an app project without Claude Code, `/speckit-specify` still looks for the next number in `specs/` alone, so check the number there if you have archived specs.
* **A security hole in the older bash script is closed.** A crafted number for a new feature could run a command. A refresh on Linux or macOS closes it. A refresh on Windows writes only the PowerShell scripts and leaves an older `.specify/scripts/bash/` as it is. If your project has that folder and you work on Windows, run the refresh on Linux or macOS first, and then on Windows. If you have only Windows, delete that folder instead.
* **The feature you work on stays on your computer.** Spec-kit now keeps `.specify/feature.json`, which says what feature that is, out of git, unless it is in git already. So another computer or a teammate does not get it, and `/speckit-plan` stops there. Tell your agent which folder in `specs/` to work in, and it can go on.
* `outputease agents check` accepts the skills of extensions by any author.

The git extension stays at the version you have. To update it, run `specify extension add git --force`, then `outputease speckit refresh`. That turns all of its hooks in `.specify/extensions.yml` on again, so look at that file after it. In an app project with Claude Code and another agent, that refresh names some of the speckit-git skills as changed. That is the update itself, unless you edited them.

With a preset installed, spec-kit's scripts now need Python 3 with the PyYAML module, on every system. Before, they went on without it. With bash they also need Python 3 once an extension is installed, and when a new feature gets its name from text with any character outside plain ASCII, such as an accented letter, a long dash or a curly apostrophe.

### Fixed

#### Your agent asks before it merges

* In projects that the toolkit set up, `gh pr merge` could run without a question: always in OpenCode, in Codex where you had given it access to the network, and in Claude Code where it does not ask about every command, as in auto mode. Now they ask first, as they do before a push and a new pull request. `outputease update` brings this to a project that you have, with these exceptions:
  * In an app project where you changed the agent's settings (`.claude/settings.json`, `.agents/targets/claude/settings.json` or `opencode.json`), the update asks about that file in a terminal. If you keep yours, or use `--yes`, it stays **without the new rules**. `view diff` shows the lines with `merge` to add. The notes of 0.7.3 say how to have both, under "Getting the new rules into a project".
  * In a project that has only the workflow, an `opencode.json` of your own at the top stays as it is, and the update prints the lines to add.
  * If the project keeps its own version of `.codex/rules/push-consent.rules`, that file stays as it is, and the update prints the line to add.
  * An app or package that you added to a monorepo has its own settings, which count when you start the agent in that folder, and `update` does not reach them. Update the monorepo first. Then copy the six lines with `merge` under `ask` from its `.claude/settings.json` to that of the app or package. If the monorepo has no such file, take them from its `.agents/targets/claude/settings.json`. If the app or package has a folder `.agents/`, add them in its `.agents/targets/claude/settings.json` instead, and run `outputease agents generate` in it. That also brings the new rules for OpenCode.
* Where nobody can answer, as in `codex exec`, `claude -p` or `opencode run`, a question counts as a no. So a job in which the agent merges a pull request can stop merging after this update. Let the script that starts the agent do the merge.
* Some merges are still not seen, such as one through `gh api`, inside a script, or behind an alias. Claude Code and OpenCode also miss one inside `bash -c`. The same goes for a push. The README says more under "Hooks in a project".

#### Project files made to do harm

A file in a project that you cloned could fill your computer's memory, or keep a command busy for minutes, when you ran `outputease` there.

* The toolkit now looks at what a JSON or TOML file would cost before it reads it. It does not use one that costs too much, and for most files it says which one and why.
* The guards of Codex and OpenCode refuse an edit where `.agents/generated.manifest.json` is made in that way. Reading a file still works.
* A list in `.agents/`, such as the one in `order.json`, may have at most 10,000 entries.
* This does not catch everything, so still look at a project from a stranger before you run anything in it.

#### What you have set is kept

* If the folder `.agents/` was very large at some time, for example with a `node_modules` in it, `.agents/generated.manifest.json` could grow over 5 MB. Then `outputease update`, `outputease speckit`, `outputease agents check` and `outputease agents generate` all stopped at it. Now `outputease update` writes it again and leaves your own files and edits alone. `outputease agents generate` writes it again too, but as always it replaces what you changed by hand in generated files. Where that is not possible, the message says how to go on.
* If that file has a merge conflict, `outputease agents generate --targets` wrote over files of your own. Now it stops, and says how to get the file back.
* A refresh of spec-kit put your settings in `.specify/init-options.json` and `.specify/integration.json` back to the defaults: how specs are numbered, and the agents that you added to spec-kit. In an app project it always did that. In a project that has only the workflow, it did so where a file started with a byte order mark (a hidden mark that Windows PowerShell 5.1 can put at the start of a file), or where `integration.json` had an older form. Now both are kept. If you chose spec-kit's default agent with `specify integration use`, do that again after the refresh.
* Two cases are left in an app project. If `.specify/init-options.json` starts with such a mark, the refresh stops and changes nothing in the project: save the file as UTF-8 without BOM, then run the refresh again. If that file has `branch_numbering`, the older name of `feature_numbering`, rename it before you refresh, or the numbering goes back to `sequential`.

## 0.7.4 (2026-12-28)

The secret scan of `/dev-check`, `/commit wip` and `/session-end` also finds a key, token or password that is set with `||=`, `??=` or `?=`. When your agent reads, edits or searches files with its own file tools, the guards for secret files now look at every symbolic link on the way, and long chains of links no longer hold them up.

To update a project, run `outputease upgrade`. Where it only prints a command, as with npm and pnpm, run that one too. Then run `outputease update` in the project, and commit what it brings. If the project has its own copy of the toolkit, raise that copy too: `npm install -D "@outputease/toolkit@^0.7.4"`, or the same with your package manager.

An app or package that you added to a monorepo has its own copies of Claude Code's hooks and of OpenCode's guard. They count when you start the agent in that folder, and `update` does not reach them. To renew them, make a new app in the monorepo with `outputease init` and the same agents. Copy the files in its `.claude/hooks/` over those in your app's `.claude/hooks/`. If your app has a folder `.agents/`, copy the files in the new app's `.agents/targets/claude/hooks/` and `.agents/targets/opencode/plugin/` to the same places in your app instead, and run `outputease agents generate` in your app. Then delete the new app.

### Fixed

#### The secret scan

* A key, token or password behind `||=`, `??=` or a Makefile's `?=` got through, as in `process.env.API_KEY ??= "<the key>"`. These three now count like a plain `=`. Most keys with a form of their own, such as those that start with `ghp_` or `sk-`, were found there before too.
* In `token = login(password: env.ADMIN || "<the password>")` the scan only asked whether the text looks like a token, so many passwords got through. Now it also asks whether the text looks like a password. The same goes for `??` and `or`. A password on the line below the `||` is still missed.
* In a Makefile, a value without quotes on the line below `API_KEY ?= \` or `API_KEY = \` is not found. In CoffeeScript, where `API_KEY ?=` ends a line, a key in quotes right below it is found, but mostly not one inside a call or an `if`.
* The other limits that the notes of 0.7.3 name are still there. `RESULT: clean` is no proof that a change holds no secret.

#### The guards for secret and generated files

* **Links to secret files.** The guards of Claude Code, Codex and OpenCode looked at the path as the agent typed it and at the file where it ends. A link in between, with the name of a secret file, went unseen. Now they look at every link on the way, and say which one it was. The same goes for lock files. For generated files only the path as typed and the file at its end count, as before.
* **Links in shell commands** are still not followed. `cat notes.txt` prints a secret file that `notes.txt` links to. Codex reads and searches files with such commands, so in Codex the links count only when it edits a file.
* **Long chains of links.** A project with chains of long links could keep a guard busy for many seconds, and Codex lets an edit through when a guard takes over 5 seconds. Now a guard refuses a path with more than 63 links or about 1000 folders on the way to the file, and one whose links lead to a path of more than about 4096 characters. It also refuses links that it cannot follow, such as those that lead in a circle.
* **Many files at once.** In Codex and OpenCode, a guard refuses a patch with more files than it can look up in about 4 seconds, and asks for fewer files at a time. That can happen with about 25 files on a slow network drive.
* A link to a network server that does not answer can still hold a guard up, and Codex then lets the edit through.
* On Windows, the guards take a little longer for each file, mostly on a network drive.

#### Claude Code's hooks after an edit and at the end of a turn

Only projects that `init` made for Claude Code have these two. One formats the edited file and warns about some imports. The other runs the project's `typecheck` script.

* They ignore a `pnpm-workspace.yaml` or `turbo.json` that is over 5 MB or is no plain file. A link to a device in such a place could fill the memory.
* The typecheck report names each check by its command and folder. That name now stays in one line and is shortened to about 200 characters, because a project could use it to put text of its own in front of your agent. What the typecheck itself prints still reaches the agent as before, with any folder names in it.
* In a monorepo, the first hook warns about an import that reaches into the source of another package, such as `@acme/ui/src/button`. It no longer does so for a scope that npm refuses, such as `@büro`.

## 0.7.3 (2026-12-28)

The secret scan of `/dev-check`, `/commit wip` and `/session-end` knows many more kinds of secrets. Your agent asks you before more ways to push. `/dev-check` has a verdict of its own for a check that could not run, and `/commit` warns before a very large binary file goes in. A very large list of generated files no longer makes the toolkit take gigabytes of memory, and neither do most very large settings files. A large video in the folder of a skill no longer blocks `outputease update`, and "view diff" no longer locks up the terminal.

To update a project, run `outputease upgrade`. Where it only prints a command, as with npm and pnpm, run that one too. Then run `outputease update` in the project, and commit what it brings. If the project has its own copy of the toolkit, raise that copy too: `npm install -D "@outputease/toolkit@^0.7.3"`, or the same with your package manager.

### Added

#### A wider secret scan

* The three skills now start one script, `.outputease-workflow/secret-scan.cjs`. Before, they looked for `sk-` keys, Stripe's live secret keys, private key headers, and values given with `=` to a name that ends in `api_key` or `private_key`. The script also knows:
  * the keys and tokens of common services, such as GitHub, GitLab, AWS, Google, Azure, Slack, Discord, Supabase, Vercel, Cloudflare, npm, SendGrid and Twilio.
  * passwords in web addresses and connection strings.
  * the value of a setting whose name says password, secret, token or key, when it looks like a real one.
* It prints the names of the files and the kinds that it found, never the secret itself. Of a very long list it prints the first part and the number of the rest. The last line is the result: `RESULT: clean`, `RESULT: <n> to look at`, or `RESULT: did not run` with the reason.
* It looks only at lines that a change adds, and at new files. A change that only takes a secret out is no longer a hit. `/session-end` still finds a secret that one commit adds and a later one takes out.
* It runs on your computer and sends nothing anywhere. It needs Node.js 20 or later. It was tried on Linux and Windows, not on a Mac.
* A made-up key in a test can be a hit. `/dev-check` then names the file and fails, until that change is committed. `/commit wip` and `/session-end` ask you about it, unless the agent made that change itself in this session and knows that it adds no secret. There is no setting that silences a hit.

Getting the script into a project:

* `init`, `workflow` and `update` write it, whichever agents the project uses. Commit it, because a clone without it has no scan: the skills then say that the scan did not run, and `/session-end` holds the push. When you delete it, `outputease update` brings it back.
* When you add an app or package to a monorepo, run `init` in the monorepo's top folder: it puts the script there. From another folder, such as `apps/`, it says where to copy it. In a project that is not at the top of its git repository, `init` and `update` say where to copy it.
* If you edited one of the three skills, `update` keeps yours unless you say otherwise, and yours goes on with the older and narrower scan. The older `/dev-check` and `/commit wip` name the new script, `.outputease-workflow/secret-scan.cjs`, until you commit it. The older `/session-end` names it until it is pushed, and asks you about it first. The script holds no secret.
* An app or package that you added to a monorepo earlier has its own copies of the skills, and `update` does not reach them. To give it the new scan, update the monorepo first, then copy the folders `commit`, `dev-check` and `session-end` from the monorepo's `.claude/skills/` into its own. If the app or package has a folder `.agents/`, copy them from the monorepo's `.agents/skills/` into its own instead, and run `outputease agents generate` in it. If the monorepo has no such folder, make a new app in it with the same agents, and copy them from there.

The scan goes by the name of a setting and the look of its value, so `RESULT: clean` is no proof that a change holds no secret. Most keys with a form of their own, such as those that start with `ghp_` or `sk-`, are found under any name. What is said below about names, length, signs and the way a key is written is about all other values. This is what the scan misses, always or often:

* **Some of Google's API keys that start with `AIza`.** Keys for Maps and Firebase are public, because they stand in the web pages that use them, and all of these keys look the same. So the name decides. `API_KEY` and `GEMINI_API_KEY` count. `MAPS_API_KEY` and `FIREBASE_API_KEY` do not. Neither does `apiKey`, unless it stands on one line with a call of Google's AI library, as in `new GoogleGenAI({ apiKey: "<the key>" })`. Most names that end like it, such as `llmApiKey`, do not count either, and neither does a key without a name, as in a web address or in `new GoogleGenerativeAI("<the key>")`. `geminiApiKey` and `googleApiKey` count. Give a Gemini key a name such as `GEMINI_API_KEY`. The other way round, a public key under `GOOGLE_MAPS_API_KEY` is a hit.
* **Some keys that stand in the code as the fallback of another setting.** `const API_KEY = env.GEMINI || "<the key>"` is found, and so are the forms with `??`, `?:`, `or`, `else`, `getenv("GEMINI", "<the key>")` and `${GEMINI:-<the key>}`. It misses a key that is set with `??=`, `||=` or `?=`, `setApiKey(x || "<the key>")`, Spring's `${GEMINI:<the key>}`, and a key behind a public name, such as `env.SITE_KEY`. Where the name ends in `:`, as in `apiKey:`, it also misses a key that stands on a later line than the start of the value, right behind a `?`, behind a call with several arguments, or in such a call, as in `coalesce(x, "<the key>")`. In a call that looks up a setting, such as `getenv("GEMINI", "<the key>")`, it is found there too. The other way round, a UUID in such a place is a hit: `primaryKey: row.id ?? "<a UUID>"`.
* **Some keys in brackets, calls, lists and maps.** With `=` behind a name such as `API_KEY`, `ACCESS_TOKEN` or `CLIENT_SECRET`, most are found, also on a later line: `API_KEY = ("<the key>")`, `new Key("<the key>")`, `{ prod: "<the key>" }`. Most are missed behind a `:`, as in `apiKey: ["<the key>"]`, and so are most passwords. They are also missed under a bare `token` or `secret`, and under most other names of your own, such as `weatherKey`. Under a name in the plural, such as `API_KEYS`, they are missed everywhere, also in a plain `API_KEYS=<the key>`. In a map it misses a key with a label such as `email`, `user` or `version`, and in Java or C# many keys behind a type such as `Key`, as in `Key API_KEY = new Key("<the key>")`. A key that looks like an id, such as a UUID or 40 hex digits in a call, is missed too. So is one that you replace in a long list or map, when the name stands more than 20 lines above it. The other way round, a harmless random text in such a place is a hit: `apiKey = createThing("<random text>")`.
* **Keys that are not written as one plain text**, such as a text over several lines in `"""` or `<<EOF`, a list of numbers, one with a `${...}` in it, one without quotes inside `$(...)`, `"Token <the key>"`, and one of two names that are set at once, as in `url, api_key = "x", "<the key>"`. A plain `API_KEY=<the key>` without quotes is found.
* **Values under a name that sounds public or like a mere label**, such as `NEXT_PUBLIC_API_KEY`, `PAGE_TOKEN` or `CACHE_KEY`. A setting that is only called `key`, in small letters, mostly does not count either.
* **Short values**: passwords under 8 characters, many passwords of 8 to 11 characters that hold only hex digits, API keys under 10, and other secrets and tokens under 16. A name of your own can need a longer value, such as 20 characters for `botSecret` and 32 for `weatherKey`. Under a name like `weatherKey` a value of exactly 40 characters is never found, because it looks like the id of a commit.
* **Values made only of small letters, only of capitals or only of digits.** Under `API_KEY` and `PRIVATE_KEY` most of them count from 20 letters or 16 digits.
* **Passwords under 12 characters without a digit**, about half of the longer ones that hold only letters, and secrets, tokens and keys under 40 characters with many signs.
* **Passwords that a person made up.** Plain words, `postgres123` and `Welcome2025` pass everywhere. One that is harder to guess passes in tests, seed files, Storybook files, translations, documents and example files such as `.env.example`, in web addresses, and in the address of a database on your own computer or on a host without a dot in its name, such as `db`. In such files the scan also misses many random passwords, above all short ones.
* App passwords of Gmail, sharing links of Azure storage, the master key file of Rails, and a private PGP key that stands line by line in quotes in the code.
* Anything in a commit message or in the name of a file.

In some ways the older scan was stricter:

* It stopped at every value given with `=` to a name that ends in `api_key` or `private_key`. The new one lets words, public names and values under 10 characters pass there, and the kinds of keys named above. Of real keys with 10 to 15 letters and digits it misses up to three in ten, and up to half of those that hold only capitals and the digits 2 to 7.
* It stopped at the first line of every private key other than PGP's. The new one lets that line pass where a quote, a slash or a closing bracket follows right behind it and no key comes after it, as in code that looks for it.

#### A check that could not run

* A check that you list under `checks` in `.outputease-workflow/config.json` can end with exit status `75` to say that it could not do its work here, for example because a program is missing. `/dev-check` then reports DID NOT RUN with the reason, and the verdict INCOMPLETE when nothing failed. Before, that counted as a failure. INCOMPLETE is not a pass.
* `/session-end` names such a check in its report, then commits and pushes as usual. It no longer warns of a failure or writes one into `HANDOFF.md` for it. In a project that has no checks set up, the report says so, and `/session-end` commits and pushes there too.

#### Large and binary files

* `/commit` stages pictures, sounds and models like any other file. Before the commit it names each binary file over 50 MiB, and says that GitHub refuses a file over 100 MiB. The warning stops nothing. It does not see a large text file, or a file that was only moved. A file in git-lfs needs no warning and gets none.

### Changed

#### Questions before a push

* Claude Code and OpenCode also ask you where options stand in the middle, as in `git -C ../other push`, and before `gh pr new`. Before, such a push could go out without a question: always in OpenCode, and in Claude Code where it does not ask about every command, as in auto mode. OpenCode also asks about a plain `git push` or `gh pr create` behind `timeout`, `sudo`, or `env` with a variable.
* Codex asks only about a command that starts with `git push` or `gh pr create`, on a line without extras. So `git push 2>&1` or `bash -c 'git push'` could go out without a question where you had given Codex access to the network. Now a guard refuses such a line and tells the agent to send it plainly, and then Codex asks. The guard runs once you trust the project's hooks in Codex. It also refuses `gh pr create --body "$(cat notes.md)"`: the agent then uses `--body-file`.
* Some ways to push still go out without a question. In all three agents: a push that a script makes, one where a git alias or a variable stands for `git` or `push`, and other commands such as `git subtree push`, `gh repo create --push` and `gh api`. In Claude Code and OpenCode also a push inside `bash -c`, or behind a program such as `docker exec`. OpenCode misses more, and the toolkit's README says what.
* Now and then a harmless command brings up the question, such as `git -C ../other stash push`.
* Where nobody can answer, as in `codex exec`, `claude -p` or `opencode run`, a question counts as a no. So a job in which the agent pushes in one of these forms can stop pushing after this update. Let the script that starts the agent do the push.

Getting the new rules into a project:

* In a workflow-only project, `outputease update` adds them to `.claude/settings.json` and to OpenCode's settings, and keeps what you added there. It does not change an `opencode.json` of your own at the top of the project, and prints the lines to add.
* In a project that `init` made, `update` adds them only to a settings file that you did not change. Commands that you allowed in Claude Code do not count as a change if they stand in `.agents/targets/claude/settings.json`, or if the project has no folder `.agents/`. If you did change a file, `update` asks about it in a terminal, and `--yes` keeps yours **without the new rules**. If you choose to overwrite, you get the rules and lose your changes. To have both, keep yours, and then:
  * In a project without `.agents/`, add the lines that `view diff` shows.
  * In a project with `.agents/`, first copy your own lines out of `.claude/settings.json` and `opencode.json`, because the next step writes both files anew. Put your lines for Claude Code and the new ones into `.agents/targets/claude/settings.json`, and run `outputease agents generate`. Then put your lines for OpenCode back into `opencode.json`, and keep a copy of them. As before, `outputease agents check` fails while your own lines are in this file, and so does that step in the `ci.yml` that `init` made. Each later `outputease agents generate` takes your lines out again.
* An app or package that you added to a monorepo earlier has its own settings, which count when you start the agent in that folder, and `update` does not reach them. Update the monorepo first, then add the new lines under `ask` from its `.claude/settings.json` to that of the app or package. If the monorepo has no such file, take the lines from its `.agents/targets/claude/settings.json`. If the app or package has a folder `.agents/`, add them in its `.agents/targets/claude/settings.json` instead, and run `outputease agents generate` in it.
* If you took the old rules for Claude Code or OpenCode out of a workflow-only project, `update` adds the new ones once. Take those out too, and they stay out. A rule file of Codex that you took out stays out, but the new guard comes in all the same.

#### Checks, commits and dependencies

* `/dev-check` gives each check that you list under `checks` more time: 10 minutes instead of 2 in Claude Code and OpenCode. In Codex it waits until the check has ended. The scripts in `package.json` keep the agent's usual limit.
* OpenCode never shows an agent the exit status of a command, and Claude Code hides it after some searches and comparisons. So a check under `checks` that failed could count as passed. Now `/dev-check` has the status printed, and reports an error when there is none. For the scripts in `package.json` nothing changes: in OpenCode the agent still goes by what they print.
* `/commit` also stages no signing keys, key stores or licence files that unlock a program, unless you say that they hold no secret. The agent goes by what the file is, because most of them hold no text that a scan could know. It does not look for one that you staged yourself, so check that before you ask for the commit.
* In projects that `init` makes from now on, Biome leaves the folder `.outputease-workflow/` alone. In an older project where you changed Biome's settings, add `"!.outputease-workflow"` at the end of the list `files.includes` in `biome.json`. Otherwise `check` can fail on the new script, or `format` can rewrite it, and `update` then takes it for a file that you edited.
* The toolkit asks for newer versions of two packages that it uses, `zod` 4.6.6 and `smol-toml` 1.9.0 or later. Older ones have known security faults.

### Fixed

#### Very large files in a project

* A very large file in a project that you cloned could make `outputease` or a hook take gigabytes of memory, or keep it busy for a long time. 0.7.2 had a limit for only some files and places. Now these have one:
  * 1 MB for a file that people write by hand, such as `.outputease-workflow/config.json` and `.agents/mcp/servers.json`. A command that needs one over the limit stops and names the file and the limit. In a workflow-only project, `update` and `workflow` go on without a settings file over the limit that they would add rules to, such as `.claude/settings.json`. They leave it as it is and name it.
  * 5 MB for what grows with a project, such as `package.json` and `.agents/generated.manifest.json`, the list of generated files. The hooks go by it too: with a `package.json` over 5 MB, Claude Code's typecheck at the end of a turn does not run, and says nothing.
* When that list is over the limit, the guards that protect generated files refuse every edit that an agent makes with its edit tools or a patch, and say how to put the list right. Without the list they cannot know which files are generated.
* The name of a server in `.agents/mcp/servers.json` can take up to 200 characters. A longer one worked before, and is now refused.
* A crafted `.agents/mcp/servers.json` could make `outputease agents check` hang. That is fixed.
* The guards of Codex and OpenCode no longer take too long over a patch of many files. Codex lets an edit through when a guard takes too long.
* These limits are no full protection. The other files in the folder of a skill or in `.agents/targets/` have no limit. Run `outputease` only in a project that you trust.

#### Large files that are only copied

* For Claude Code, `outputease agents generate` copies the other files in the folder of a skill, such as a video. When one was over 5 MB, the first run wrote the copy, and then every later run stopped at it, and so did `outputease agents check` and `outputease update`. Now they go on.
* `outputease speckit init` could stop halfway for the same reason. Update the project, then run it again to complete it.
* When spec-kit is refreshed and that undoes a change of yours in one of its files over 5 MB, the change is now named, as in smaller files.

#### "View diff" in `outputease update`

* When a file had thousands of changed lines, "view diff" could lock up the terminal for minutes. Now it stops looking for the differences after 3 seconds. If it has found them all by then, it shows them in full. If not, it shows none of them and says how large both files are. Then it asks you again. Looking at a diff changes nothing.

#### `outputease agents generate`

* It could write a list of generated files that was too large to be read again, for example with a `node_modules` folder in a skill. The next run then failed. Now it leaves out files that git ignores in the folder of a skill, unless git ignores the whole skill. Files in `.agents/targets/` still count, also when git ignores them. If the list would still be too large, it stops before it writes anything and names the folder that has the most files.
* So the list can get shorter once after this update. Commit that change like any other.
* If the list in your project is already over 5 MB, `update` stops at it too. First take the folder with very many files out of `.agents/`. If it is in the folder of a skill and not committed, it is enough that git ignores it. If there is a copy of that folder outside `.agents/`, as in `.claude/skills/`, delete it too, or `outputease agents check` names every file in it. Then restore an older list from git, or delete the list and run `outputease agents generate --targets <ids>` with the agents of your project, for example `--targets claude codex`. Without the list it also writes over files of your own that stand where a generated file belongs, so commit or copy those first.
* With `--targets`, it took a list over 5 MB for none at all, and then wrote over such files of your own. Now it stops. As before, it replaces edits that you made in generated files, and names them. Make such a change in `.agents/` instead.

## 0.7.2 (2026-12-26)

The toolkit ships 10 skills instead of 14, the guards know the secret files of games and more kinds of backup copies, and `/session-end` also scans the commits it is about to push.

To update a project, run `outputease upgrade`, then `outputease update` in the project. If the project has its own copy of the toolkit, raise that copy too: `npm install -D "@outputease/toolkit@^0.7.2"`, or the same with your package manager.

### Changed

#### Four skills fewer

| Gone from the toolkit | What to use now |
|---|---|
| `/recover` | `/quickstart after a crash` |
| `/checkpoint` | `/commit wip` |
| `/new-component` | nothing to type: ask for the component |
| `/gen-test` | nothing to type: ask for tests |

* `outputease update` deletes none of these files, and until you delete them the old commands still work. It names them once, with the skill index and the skill template that are retired too, and says how to delete them.
* The rules of an app project still name the old commands after an update, because `update` does not change your own files. Change `/checkpoint` to `/commit wip` and `/recover` to `/quickstart` in `CLAUDE.md`, or in `.agents/instructions/` if the project has that folder, and in `HANDOFF.md` and `CONTRIBUTING.md`. In a workflow-only project `update` brings the rules up to date, unless you edited them.
* If you edited your project's `/quickstart`, `/commit` or `/session-end`, `update` asks in a terminal whether to replace it, and keeps no copy of yours if you say yes. As long as yours stays, take the newer one before you delete the old command.
* `/quickstart` also says when a merge or a rebase is under way, lists each stash with its age, and names the other worktrees with their branches. After a crash it looks for unsaved work in those too.
* `/commit wip` scans what is staged for secrets, then makes a `wip` commit through the normal hooks. It makes none in the middle of a merge or a rebase. A new env file goes in only when you said that it holds no secret.
* Unlike `/checkpoint`, `/commit wip` does not touch `HANDOFF.md` or a task list: `/session-end` does that. New projects and workflow-only projects have a rule for what happens in between. To an older app project, add it yourself: "When something happened outside git, note that one fact in `HANDOFF.md` right away, because no commit records it."

#### New web projects

* `lint`, `format` and `check` of a new Next.js project look at the whole project, not only at `app/`, and leave out what git ignores. In a workspace app they still look at fewer folders, and its README says so. An update does not change the scripts of an existing project.

### Fixed

#### Guards

* The guards, which Claude Code, Codex and OpenCode have, refuse more files that hold a key, a password or a licence of a game, its engine or its store:
  * Apple: `*.p8` keys and `*.mobileprovision` profiles.
  * Android and Google Play: `keystore.properties` and `*-credentials.json`.
  * Godot: `*.gdkey` and `export_credentials.cfg`.
  * Unity: `*.ulf`, `UnityEntitlementLicense.xml`, `.upmconfig.toml` and `upmconfig.toml`, the two port files of its open editor, and everything in `Unity/licenses` and `MemoryCaptures`.
  * Unreal: `DefaultCrypto.ini`, and `Crypto.json` anywhere below a folder named `Saved`.
  * Steam, itch.io and Sentry: `config.vdf`, `butler_creds`, `sentry.properties`, `.sentryclirc` and `SentryCliOptions.asset`.
* This reaches projects that make no game too. Your agent can no longer open test data such as `fake-credentials.json`. A file that holds no secret can say so at the end of its name: `sentry.properties.example` and `AuthKey.p8.example` are allowed, and `fake-credentials.example.json` too.
* Every `*.p8` file is refused. PICO-8 saves its games under that ending too, and a guard goes by the name alone, so your agent cannot open them.
* In a folder named `secrets`, your agent can now open and edit C# files, scenes, prefabs, Godot scripts, and the usual kinds of pictures, sounds and models, one file at a time by its name: `levels/secrets/Door.cs` or `levels/secrets/room.tscn`, for example. Files that are mostly data, such as `.tres`, `.asset` and `.json`, stay refused there, and so does a search through the whole folder.
* The guards go by the text of a command, so they do not stop every way to read a file. A search through a subfolder that is named like a game file, such as `levels/secrets/Acme.Unity`, was refused before and is not now.
* The `.gitignore` of a new app project lists the new names. `outputease update` does not add them to a `.gitignore` that is already there, so add the ones you need.
* A command that only mentions one of these names can be refused too, when a part of it looks like a read, such as `find . -name config.vdf` or a `| head -20` behind it. `find ./ -name config.vdf` works, and so do two commands in place of one.
* The guards refuse more kinds of copies of a secret file: one in a copy of a secret folder (`.aws.bak/credentials`), one with several endings or a number (`secrets.yaml.bak~`, `id_rsa.~1~`), and one with `.tmp`, `.swp` or a number behind its name (`secrets.yaml.tmp`). A search with a glob in place of the ending, such as `secrets.yaml.*`, is refused too. Not covered yet: most swap files of Vim, which have a dot in front as well, such as `.secrets.yaml.swp`.
* A copy of an env template, such as `.env.example.tmp`, is allowed.

#### Skills

* `/session-end` also scans the commits that its push would publish, so it sees a line that one commit added and a later one took out. Like the scan of `/dev-check` and `/commit wip`, it knows env files by their name, and in the text `sk-` keys, Stripe's secret keys, private key headers, and values given with `=` to a name that ends in `api_key` or `private_key`. It does not know other secrets, such as a GitHub token, an AWS key or a password.
* It asks you about a hit, unless the agent made that change itself in this session and knows that it adds no secret. The push is held until you say that the commit may go out, or until the commit is changed. It does not ask again about a commit that you settled. When a scan or the fetch before it fails, it holds the push too.
* `/dev-check` asks before it takes a changed env file out of git when a commit already holds that file.
* `/quickstart` works in a repository that has no commit yet.

#### Typecheck at the end of a turn

* In Claude Code, the agent is told of two kinds of new failures that 0.7.1 kept silent about. One is a new error whose line a turbo before 2.11.9 loses, in a turn that also fixed an error. The other is a script that fails without printing anything after another one failed before it.

#### `outputease update` and `outputease agents check`

* `update` says when the lock file or `node_modules` still has an older toolkit, although the version range in `package.json` would take the new one. It gives the command that raises it.
* A `.codex/config.toml` with a very large whole number is no longer called invalid.
* `agents check` no longer crashes when `.claude/worktrees/` holds very many files.

#### Windows

* When Biome cannot start because Microsoft's Visual C++ runtime is missing, Claude Code is told once in each session what to install.
* `agents check` and the setup of the commit check know a folder by its short name (`RUNNER~1`) and in other letter case.
* In a workflow-only project, the setup of the commit check no longer trusts the `-e` in `#!/bin/sh -e`, because Git for Windows drops it. If only that `-e` made your own hook stop a commit, the setup gives you a line that does.

## 0.7.1 (2026-12-24)

Codex asks you before a push again, the guards also refuse backup copies of secret files, and the skills that commit, push and review are more careful with secrets.

To update a project, run `outputease upgrade`, then `outputease update` in the project. If the project uses Codex and has its own copy of the toolkit, raise that copy too: `npm install -D "@outputease/toolkit@^0.7.1"`, or the same with your package manager. An older copy reports the new line in `.codex/config.toml` as drift, and takes it out the next time it generates the agent files.

### Fixed

#### Codex

* You answer what Codex asks in the project, a push and a pull request included. Since Codex 0.180.0 an AI model can answer in your place, so the project's `.codex/config.toml` now says `approvals_reviewer = "user"`. With `codex exec` nobody can answer, so a push is refused.
* `outputease update` adds that line to an older project. Where you edited the file yourself, it can leave the line to you, and then says so.

#### Guards

* The guards refuse a copy of a secret file that ends in `~`, `.bak`, `.old`, `.orig`, `.save` or `.backup`, such as `.env~` or `secrets.yaml.bak`. A copy of a template, such as `.env.example.bak`, is allowed now.
* The `.gitignore` of a new project leaves out names that end in `~`.

#### Skills

* `/session-end` asks you about a file that its secret scan flags. While a file of your work stays out of the commit for that reason, it does not push, unless you say so.
* `/checkpoint` asks you before it saves a line that its secret scan flags, unless the agent wrote that line itself and knows that it is harmless.
* `/security-review` scans the project's own files, does not open a real env file, and follows the OWASP Top 10 of 2025. It says INCOMPLETE when it could not look everywhere. It no longer runs trufflehog, which prints working secrets in full.
* `/recover` names a merge or rebase that is under way, and looks into other worktrees.
* `/dev-check` runs both `check` and `lint` where a project has both, and names the CI steps that it did not cover.
* `/commit` leaves out work that somebody else staged.
* `/quickstart` no longer sends an idea that you agreed on back to the design step.
* `/speckit-archive` repairs relative links that lead out of the folder it moves.

#### Typecheck at the end of a turn

* The agent is no longer told of the same turbo errors twice when turbo loses the last lines of its output, as versions before 2.11.9 can.

#### `outputease update`

* It names the files it wrote that git ignores, because a clone of the project would not have them.
* When it cannot merge into a file, it gives every reason.

## 0.7.0 (2026-12-24)

The toolkit now does what its page says. `outputease update` keeps your edits, the safety hooks work with every package manager, Claude Code refuses a call when a guard cannot start, and a new project starts as a git repository.

An app project below is any whole project that `outputease init` made, a library or a command-line tool too. A workflow-only project has only the agent workflow, from `outputease workflow` or from `Just the workflow` in `init`.

### What is new

#### New projects

* `outputease init` makes a git repository on branch `main`, with a first commit. If the folder had files of yours, or git does not know your name and email, the commit is left to you. A folder inside another repository gets none. `--no-git` leaves out both.
* After that commit git has nothing to show but the lock file, which you commit once: installing, type checking, building and starting the dev server change no file of the project. (A desktop project's first native build also makes `src-tauri/Cargo.lock`. Commit that too.)
* The `.gitignore` leaves out what can hold secrets: `.env` files with any ending, `.envrc`, `.dev.vars`, private keys, and the credentials of tools, but not their templates. A name such as `prod.env` is not among them. In a folder that already has a `.gitignore`, `init` puts its rules above yours, so yours have the last word.
* An install no longer removes git hooks that you already have, neither in the project nor in a repository around it. A `commit-msg` hook of yours stays too. The project's commit check is off then, and `init` names the line that turns it on.
* Every app project asks for Node.js 24, on Bun too, because the hooks and the commit check run on it. The mobile preset recommends Java 21. `init` asks for pnpm only where the project uses it.
* The project's rules say what an agent may do with git and, where you chose a backend, which one it is.
* In an app project, Claude Code may run any test and the `check` script without asking. A push and a pull request still ask.
* There is no `docs/` folder of blank forms, no unfilled `LICENSE`, and none of the old setup scripts. The README says that no license has been chosen, and how to add one.
* Monorepos have one `biome.json`, and the linter refuses an import that reaches into another package's `src/` folder. A monorepo on npm installs and runs. The local env file is in `apps/web/`, where the app reads it.
* An app or a package that you add to a workspace takes the package manager of that workspace.
* A Next.js project has a sample component test that runs with every package manager. `next dev` no longer writes its own instructions for agents into `AGENTS.md`. The setting for that also ends its reminders of security releases, so `next.config.ts` names the command that lists vulnerable packages.
* A mobile project keeps its `android/` and `ios/` folders in git, as Capacitor wants it.
* A mobile or desktop app that you build on the machine that made it no longer has React's development version in it.
* Codex projects have the same four subagents as Claude Code projects.
* Three agents have new names: Cursor is now Grok Build, OpenAI Codex CLI is Codex, and Gemini CLI is Gemini / Antigravity. `--agents` takes `cursor`, `codex` and `gemini` as before.
* Devin Desktop, or Windsurf before, is no longer offered. A project that has it goes on as before, and `--agents` still takes `windsurf`.

#### Hooks

* In an app project, Claude Code gets four hooks under Bun, npm, pnpm and Yarn alike: two guards, one that formats a file after an edit, and one that at the end of a turn checks the types of each package where a file was edited, and hands new errors to the agent. Until now, npm, pnpm and Yarn projects had no formatter and no typecheck. A workflow-only project has the guards for secret files alone, as before.
* The guards know more secret files: `.envrc`, `.dev.vars`, `terraform.tfvars` and key files of Google Cloud service accounts. They also see `grep`, `rg`, `sed` and `awk`, a command inside a loop when it names the file itself, a folder such as `.ssh` named without a slash, Claude Code's search and notebook tools, and, in the tools that read and edit files, a link that leads to a secret file.
* The guards know a generated file in more places: in Codex behind a path that climbs out of its folder, and in OpenCode in a project without git or in a folder of a larger repository.
* In Claude Code 2.1.295 or later, a guard that cannot start refuses the call. An older version lets the call pass, and before 2.1.139 the guards do not run at all. `init`, `workflow` and `update` say so when they find such a version.
* Start Claude Code in the project's top folder. In a folder below, it reads neither the hooks nor the permissions of the project. Codex finds its guards only where the project is the top folder of its git repository, and `init` and `update` say so where it is not.
* Codex and OpenCode have the guards alone, and the other agents have none. When a guard cannot start, Codex still lets the call pass. It starts hooks outside its sandbox, so none of them starts a program of your project.

#### `outputease update`

* An edit of yours stays, also in a generated file such as `CLAUDE.md` or `AGENTS.md`. Update asks only when there is a newer version of that file too, and the summary names each of those that it kept.
* All files are written as one batch. After an error, or Ctrl+C before all files are written, every file is as it was. (In a workflow-only project the next update finishes a stopped one.)
* It names the files that the toolkit no longer ships, and marks those that you had edited. It says when the project's own copy of the toolkit is too old. In a project made before 0.5 it cannot name the files, because there is no record of what was written.
* What Claude Code may run without asking stays as your project has it. The longer list is for new projects.
* When you keep settings whose guards let a call pass, it says how to get the newer hooks and keep your own changes.
* When you keep a changed `protect-sensitive.js` in a project with a `.agents/` source, it says that the newer one also guards the generated files.
* An older project gets a `.simple-git-hooks.cjs`. With the `simple-git-hooks` entry that its `package.json` has, an install deletes every other git hook, and in a folder of a larger repository the hooks of that one, whose commits it then refuses. The file is read in place of the entry and leaves other hooks alone. In a pnpm or Yarn project the commit check now runs the commitlint that is installed, and no longer fetches one for each commit.
* When you delete one of Claude Code's hooks, update also takes it out of the settings, unless you edited those, and names it. Once the file is back, the next update starts it again.
* A project with Codex gets the four subagents and a newer guide, `.codex/README.md`, at its next update. The entries of its hooks stay as they were, so Codex does not ask you to trust them again. A project with OpenCode or Gemini gets the commands for `/first-run` and `/session-end`.
* A deleted generated file is written again, unless its source in `.agents/` is gone too. So is the `package.json` beside the hooks, which they need to start.

#### Projects with a `.agents/` source

* Antigravity gets the project's MCP servers. They are in `.agents/mcp_config.json`, a generated file that every project with `gemini` has beside `.gemini/settings.json`. An older project gets it at its next update, and a file of your own there stays. Antigravity's docs have no form for a variable, so a server that takes its token from one may not get it there. It does not support the `sse` transport either. `.agents/FIDELITY.md` names each such server.
* An MCP server that takes its token from a variable, as in `${GITHUB_TOKEN}`, now gets it in Codex, OpenCode and Grok Build too. Until now, those characters were handed on in place of the token, and Codex left a header out altogether. In a project with Devin Desktop its entry has a new form as well, but its docs promise that form for OAuth alone, so try it there. Where an agent has no way to say it, `agents generate` and `outputease update` name the variable. They also warn of a token that is written out in a header, an argument or an address.
* If you put such a server into your own settings for Codex or Devin Desktop with `outputease agents apply`, it still has its old form there: run the command again with `--replace`. That also replaces a server of your own that has the name of one of the project's, so look first at what a run with `--dry-run` lists as kept.
* All files of a skill reach Claude Code, not only its `SKILL.md`. Pictures and other files that are not text are copied as they are, and a script stays executable. Before, `agents migrate` damaged such a picture. A file that git ignores, or a link that leads out of `.agents/` or to nothing, is not copied, and `agents generate` and `outputease update` name it.
* A skill may have the fields `license`, `compatibility`, `metadata` and `user-invocable`. Until now one of them stopped `generate`, `check` and `update`. So did `allowed-tools` or `argument-hint` with a list in brackets, as in `[Read, Bash(git add *)]`, which is taken now too. Text with more brackets needs quotes, as in `"[file] [format]"`: without them it still stops all three, because OpenCode would leave out the whole skill.
* `agents generate` and `agents apply` take their list of agents with commas too, and refuse a name that they do not know. Before, `generate` took such a list for no agents at all.
* `agents check` no longer reports your workflows in `.github/` when a block is for Copilot. It says when a newer toolkit wrote the project, and for a file of your own it names the place in `.agents/` where it belongs.
* `agents migrate` says that `outputease update` has to follow, because that brings the guards for Codex and OpenCode.

#### Skills

* `/continue` is now `/recover`, because Claude Code uses the old name for a command of its own. `/load-context` is retired.
* `/gen-test`, `/new-component` and the four subagents fit the test runner, the package manager and the folders of your project.
* Skills now name the commands that they may run without asking. So Claude Code asks in some places where it did not before: for a check that the project declares itself, and for the checks of `/dev-check` in a session that was started in a subfolder.
* The scan for secrets in `/dev-check` and `/checkpoint` runs in Claude Code without a question, also in a session that was started in a subfolder. `/checkpoint` lets a commit take an env file out of git.
* In a project for Claude Code alone, `/session-end` asks before it changes `CLAUDE.md`.
* OpenCode and Gemini have commands for `/first-run` and `/session-end`.

#### Other commands

* `outputease validate` without a name checks all three datasets.
* `outputease upgrade` names the one command for your kind of install, a project's own copy included.
* `outputease agents apply` lists each MCP server as added, changed, unchanged or kept, with what it starts or opens and which of your environment variables it gets, on a dry run too.
* Before spec-kit is installed, the toolkit says what that puts on your machine. Spec-kit also works in a project for Grok Build, for Devin Desktop or for Codex alone, there with spec-kit's own extensions too. In a project for Claude Code and Codex, run `outputease speckit refresh` after you add an extension.
* Where spec-kit is set up for Gemini / Antigravity, its commands are for Gemini CLI and not yet for Antigravity. `init` and the project's rules name Gemini CLI there.
* A refresh of spec-kit keeps your edits in the files that are generated from `.agents/`. It still writes spec-kit's own files again, and now names each of those that you had changed.
* `@outputease/toolkit/facts` also gives the versions that the toolkit needs, a whole run of `init`, and what each of the three setups writes.

### What breaks

* `listDocTemplates` is gone from `@outputease/toolkit/facts`.
* `@outputease/toolkit` no longer exports `DERIVED`, `loadConfig`, `REQUIRED_FIELDS`, `TOKEN_MAP`, `runListTokens`, `listTokens`, `validate`, `lintPlaceholders`, `validateInventory`, `PLACEHOLDER_REGISTRY`, `toolkitConfigSchema`, `platformTypeSchema`, or the types `PlaceholderRegistry`, `ToolkitConfig` and `PlatformType`.
* `outputease agents apply` keeps a server of yours that has the same name and other settings. Pass `--replace` to have it replaced.

A script or a habit may also notice this:

* The guards for Claude Code need version 2.1.139 now. An older one runs those of 0.6, but not the new ones, so run `claude update` before you update a project.
* `init` now makes a repository and a commit. Pass `--no-git` if your script does that itself.
* `init` refuses a value of `--scope`, `--runtime` or `--backend` that it does not know. When its input ends while a question is open, it ends with 1 and names `--preset`. Before, it ended with 0 and had made nothing.
* In a terminal without uv, a preset asks before it installs uv. Pass `--uv` or `--no-speckit`. Without a terminal nothing is asked. `--no-speckit` now leaves uv out too, unless you add `--uv`.
* A stopped `update` or `init` ends with 130 after Ctrl+C, 143 after a kill and 129 after a closed window.
* `agents generate` and `agents apply` end with 1 for an agent that they do not know, and write nothing. `apply` also ends with 1 without `--targets`, and when an agent in the list has no settings of yours to write to.
* `speckit init` and `speckit refresh` end with 1 after any error. A refresh stops before it installs anything when nothing can be generated from `.agents/`.
* `update` writes nothing and ends with an error when `.agents/` or `.outputease` is a link, or when nothing can be generated from `.agents/`. `agents check` and `agents generate` refuse a link in `.agents/` that leads to nothing. One that lies beside a skill's `SKILL.md` they only name.
* `init` refuses a folder that is a link out of the one you are in. `agents migrate` refuses when git ignores `CLAUDE.md`, `AGENTS.md` or `.mcp.json`, or when a file of yours, such as an `AGENTS.md`, stands where one would be generated.
* The guards refuse commands that let an agent list the names in an env file, such as `grep` or `sed` on it. A project whose real folder lies below one named like a folder of secrets, such as `secrets/`, has its files refused also when it is opened through a link.
* Tests no longer run at the end of a turn in a Bun project. `/dev-check` runs them.
* The dev-stacks dataset has 232 entries. The 24 that named documents no project gets are gone. Eight stay, for files that a project does get, such as `README.md` (category `template`).

### Update a project from an older version

1. Run `outputease upgrade`, then `outputease update` in the project. If `outputease` is not installed on your machine, run `bunx @outputease/toolkit@latest update` in the project instead (`npx` in an npm project). Without `@latest`, the project's own older copy runs. The same goes for each `outputease` command below. Do this before `outputease agents generate`, which replaces a file of your own that stands where 0.7.0 generates a new one, such as `.opencode/commands/session-end.md`.
2. If update prints a command that raises the project's own copy of the toolkit, run it. Until then, in a project with `.agents/`, `agents check` of the old copy fails in CI. Its advice to run `agents:generate` does not help: the old copy writes its own reports again, and the old form of a server that takes its token from a variable. With Yarn 4, wait a day after the release: until then it refuses the new version as `quarantined`.
3. If update says that the guards in your settings still run, but let a call go through when one cannot start, it kept your version of the settings. The guards in it do not see searches and notebooks either. In a project with `.agents/`, first move to `.agents/` the edits in the files that update lists as edited by hand, such as `CLAUDE.md` and `AGENTS.md`, because `agents generate` replaces them. To get the newer hooks, then:
   * Where update tells you to make a copy of `.claude/settings.json` or `.agents/targets/claude/settings.json`: do that, run `outputease update` in a terminal, and answer `overwrite` for the file. Then put your own changes back from the copy. For the file in `.agents/`, run `outputease agents generate` after that.
   * Where update tells you to move your changes to `.agents/targets/claude/settings.json`: do that, and run `outputease agents generate`.

   Then run `outputease update` once more. It names the old hook files only when no settings start them any more.
4. Look at what update listed under `No longer in the toolkit`, in each of these runs, since it names a file only once. From a file marked `(edited here)`, first move out what you want to keep. A hook among them is not started any more. Then delete the files, and a skill together with its folder. In a project with `.agents/`, run `outputease update` once more after that: until then `agents check` fails, in CI too. In `HANDOFF.md`, and in `docs/workflow.md` if you keep it, change `/continue` to `/recover`. In a workflow-only project, also take the row of `/load-context` out of `HANDOFF.md`.
5. Delete `setup-placeholders.js`, `verify-setup.js` and `toolkit.config.json`. The two scripts import what is gone, and nothing else reads the config file. Take what `SETUP.md` says of all three out as well. Keep from `docs/` what you filled in, and take what you delete out of `INDEX.md`, `README.md`, `CONTRIBUTING.md` and `SECURITY.md`.

`update` does not touch `package.json`, `biome.json`, `turbo.json`, `tsconfig.json`, `.gitignore`, CI files or the local env file of an app project. Change these by hand where they fit your project:

| Project | What to change |
|---|---|
| Any | In `biome.json`, copy the new `!` entries of `files.includes` from a new project. The most urgent ones are `"!**/*.md"` and the folders of your agents, such as `"!.claude"`: from Biome 2.6 on, `biome check --write .` rewrites `CLAUDE.md`, the skills and the hooks, and update then takes them for your edits. |
| Any | In `.gitignore`, copy the part `Files that can hold secrets` from a new project, and add `.claude/worktrees/`, where Claude Code puts its worktrees. |
| Any where you changed the `simple-git-hooks` entry in `package.json` | Such an entry stays in use, and update adds no file. It says what to do at the end of each run: add `"preserveUnused": true` to the entry, or in a folder of a larger repository take the entry out, also one that has that line already. Take the script that runs `simple-git-hooks` out with it, or an install prints an error, which does no harm. Until then an install removes every git hook that the entry does not name, and in a larger repository it adds those of the entry, which can refuse every commit there. |
| In a folder of a larger repository | If an install has already put the commit check into the larger repository, it refuses every commit there. Delete `.git/hooks/commit-msg` in that repository, and install its own hooks again. |
| Astro | Copy the `overrides` entry for `**/*.astro` too. Without it, `check` fails on the first page that uses a component of its own. |
| pnpm | In `.github/workflows/ci.yml`, change `pnpm dlx commitlint` to `pnpm --config.verify-deps-before-run=false exec commitlint`, and in `package.json` too where you had changed the `simple-git-hooks` entry. After the update, run `pnpm exec simple-git-hooks` once in each clone, because git runs its own copy of the command. |
| Yarn | Change `yarn dlx commitlint` to `yarn commitlint` in the same places. After the update, run `yarn simple-git-hooks` once in each clone. |
| Next.js | Add `next-env.d.ts` and `*.tsbuildinfo` to `.gitignore`, run `git rm --cached next-env.d.ts` if it is in git, and commit `tsconfig.json` as Next.js left it. From Next.js 16.4 on, set `agentRules: false` and `experimental: { agentUpgrade: false }` in `next.config.ts`. Otherwise `next dev` writes into `AGENTS.md`, and in a project for several agents `agents check` then fails. The second setting also ends the reminders of security releases. |
| Next.js on npm, pnpm or Yarn | Run `next typegen` once (`npx next typegen`, `pnpm exec next typegen` or `yarn next typegen`), which corrects `jsx` in `tsconfig.json`. For the `@/` alias in tests, add a `vitest.config.ts` with `resolve: { tsconfigPaths: true }`. |
| Mobile | Take `android/` and `ios/` out of `.gitignore`, add `"!android"` and `"!ios"` to `files.includes` in `biome.json`, and add `*.bat text eol=crlf` as the last line of `.gitattributes`. Then commit the two folders. Without that line, git turns the Windows line ends of `gradlew.bat` into LF. If the project's name starts with a digit, correct `appId` in `capacitor.config.ts`: no part of it may start with one. |
| Mobile and desktop | Take `NODE_ENV=development` out of the local env file. With it, a production build on your machine has the development version of React in it. |
| Any monorepo | Delete `apps/web/biome.json`. In the root's `biome.json`, put `**/` after each `!` of the build folders, or copy the list from a new project, with its `overrides`. Copy the rule `noRestrictedImports` too, with your project's name in place of the new one's: with it, the linter refuses an import from another package's `src/`. In `turbo.json`, add `"globalDependencies": ["biome.json"]`, and `"inputs": ["$TURBO_DEFAULT$", ".env*"]` to the `build` task. Move `.env.local` from the root to `apps/web/`. |
| Next.js monorepo on Bun | Run `bun add -d @types/node` in `apps/web`. |
| npm monorepo | In `apps/web/package.json`, write `"*"` for `"workspace:*"`. In the root `package.json`, add `"packageManager": "npm@12.2.3"`. |

A project made by 0.4 has no record of what was written, so every changed file counts as your edit. Go through them with update in a terminal. Together with the settings, take each file in the hooks folder that you did not change yourself: the newer settings rely on the newer hooks. It also takes these steps by hand:

* Update lists nothing for step 4, in any run. Delete the folders `continue` and `load-context` in `.claude/skills/`, and `.claude/docs/SPECKIT-UPGRADE.md`. Once you have the newer settings, delete `auto-format.js`, `batch-test.js`, `prevent-barrel-bypass.js`, `protect-generated.js`, `record-edits.js` and `reset-edits.js` in `.claude/hooks/` too. Look first whether you changed one of them: `git log -- <file>` shows it.
* In a project with `.agents/`, delete the same files in `.agents/skills/` and `.agents/targets/claude/` first. `outputease agents check` of 0.7.0 then names each copy that is left, those in `.opencode/commands/` too. Keep the `protect-generated.js` in the folders for Codex.
* In `scripts/install-claude-plugins.sh`, add `--scope project` to each `claude plugin` line (`--scope local` in a project with `.agents/`), or it installs for your whole machine.
* With Devin Desktop, delete `.devin/config.json`: the servers are in `.devin/mcp_config.json` now.

`update` leaves an app project's own rules and its README as they are, so the new git rules, the text on the backend, and the new README reach new projects only.

A workflow-only project needs steps 1 and 4 and nothing else. There, `update` brings the rules up to date too, and adds `.claude/worktrees/` to `.gitignore`.

### ⚠ BREAKING CHANGES

* **toolkit:** `outputease agents apply` no longer replaces a server that is in the user's configuration with other settings. Pass `--replace` for that.

### Added

* **toolkit:** a new project's .gitignore leaves out what the guards call a secret
* **toolkit:** Antigravity gets a project's MCP servers
* **toolkit:** Claude Code's file guard also knows the generated files
* **toolkit:** give a whole run of init as data
* **toolkit:** give Codex projects the four subagents that Claude Code projects have
* **toolkit:** give the facts the versions the toolkit needs and the hooks that can refuse
* **toolkit:** give what each of the three setups writes as data
* **toolkit:** have the linter refuse imports that skip a package's barrel
* **toolkit:** have update leave out hooks in use, and say what new ones need
* **toolkit:** have update name the files that the toolkit no longer has
* **toolkit:** have update say when the project's own copy is too old
* **toolkit:** init makes a git repository with a first commit
* **toolkit:** keep hand edits in generated files on update, and write all or nothing
* **toolkit:** let a new project's agent run any test, and the check script, without asking
* **toolkit:** name the files that update kept, and where an edit in a generated one belongs
* **toolkit:** offer six agents, under the names that people use for them
* **toolkit:** one hook after an edit that works with every package manager
* **toolkit:** say in generated instructions where they are edited
* **toolkit:** say what spec-kit puts on the machine before it is installed
* **toolkit:** show the agents by name in init's question, with the id that --agents takes
* **toolkit:** start workflow-only guards without a shell, and block when they cannot start
* **toolkit:** state in every new project what an agent may do with git
* **toolkit:** tell agents which backend a new project has
* **toolkit:** the end-of-turn typecheck works in any project and brings the errors back
* **toolkit:** undo what update or init wrote when it is stopped
* **toolkit:** warn where the Claude Code on this machine is too old for the guards
* **toolkit:** work out the generated files of an update before anything is written

### Fixed

* **toolkit:** /checkpoint lets a commit take an env file out of git
* **toolkit:** /checkpoint looks for staged env files in a session begun below the root
* **toolkit:** /first-run names the script that goes with a git hook entry
* **toolkit:** /first-run saves the user's git hooks in a project from an older toolkit
* **toolkit:** /gen-test runs one test file of a package with pnpm and yarn without a question
* **toolkit:** a clone without its submodules has no extra skill files
* **toolkit:** a dry run of update tells what a hook will do after it, not what it does now
* **toolkit:** a fault in .agents/ names its file in one line
* **toolkit:** a file that is no text goes through .agents/ with its own bytes
* **toolkit:** a glob over env templates may be searched, as it may be read
* **toolkit:** a link or a manifest cannot add a line to what a guard says
* **toolkit:** a mobile project's android and ios folders go into git
* **toolkit:** a monorepo with a scoped name installs with npm and pnpm
* **toolkit:** a new .gitignore hides no npm settings, certificates or source
* **toolkit:** a new monorepo ignores a later mobile app's android and ios folders
* **toolkit:** a new Next.js project stays clean after its first commands
* **toolkit:** a new project says that its commit check is off only where it is, and then always
* **toolkit:** a new project's commit check leaves every other git hook alone
* **toolkit:** a new project's rules name what its agents and its stack have
* **toolkit:** a new workspace member is on the package manager of its workspace
* **toolkit:** a script that can be started can be started in its copy too
* **toolkit:** a search through nothing but templates of env files goes on
* **toolkit:** a server gets its token in Codex, OpenCode, Cursor and Devin
* **toolkit:** a skill may have the fields that the skill template names
* **toolkit:** a skill's file whose copy git would ignore does not turn CI red
* **toolkit:** a strict project that imports the facts typechecks again
* **toolkit:** a submodule in a skill does not hide what git ignores there
* **toolkit:** advise a way to the newer guards that works with what update offers
* **toolkit:** advise on installing git where the one there does not work
* **toolkit:** agents apply knows a variable in each agent's own form
* **toolkit:** agents apply names the variables that a server gets
* **toolkit:** agents apply shows the whole path of a file that a server takes
* **toolkit:** agents apply warns of a token that stands as plain text
* **toolkit:** agents check leaves the rest of .github/ alone
* **toolkit:** agents check says when a newer toolkit wrote the project
* **toolkit:** agents check says where in .agents/ an extra file belongs
* **toolkit:** agents check sends only a skill to .agents/skills/
* **toolkit:** agents generate and apply refuse an agent that they do not know
* **toolkit:** agents generate and check warn of a token in servers.json
* **toolkit:** agents migrate names a server's variable that Codex does not get
* **toolkit:** agents migrate says that Codex and OpenCode have no guards yet
* **toolkit:** an install changes no committed file of a new project
* **toolkit:** Claude Code gets the other files of a skill
* **toolkit:** close a dry run of init without a claim that a folder was made
* **toolkit:** Codex's guard knows a generated file behind a path that climbs
* **toolkit:** describe the finished commands in both READMEs and in upgrade's summary
* **toolkit:** do not blame the toolkit's templates on a dry run of update
* **toolkit:** do not call every newer version of a kept file the toolkit's
* **toolkit:** do not tell init users that update would overwrite their CLAUDE.md
* **toolkit:** finish the MCP step and the description of /first-run
* **toolkit:** fit /first-run to projects that an older toolkit made
* **toolkit:** fit SETUP.md's steps to the project's agents
* **toolkit:** git ignores Claude Code's worktrees in new and workflow projects
* **toolkit:** give a new monorepo one biome.json, so that Biome works from its root
* **toolkit:** give a Next.js app the plain sample test beside settings of the user's
* **toolkit:** give Codex projects the guards only, not the formatter or the typecheck
* **toolkit:** give Next.js apps on Bun the Node.js types that Next.js needs
* **toolkit:** have /first-run look at the PATH before it blames the hook files
* **toolkit:** have /new-component find a framework that is a dev dependency
* **toolkit:** have /session-end push nothing in a project with no remote
* **toolkit:** have `agents apply` name each server, and keep the user's own
* **toolkit:** have `agents migrate` refuse where a file that only the user has would be lost
* **toolkit:** have `agents migrate` say in one line which file it cannot read
* **toolkit:** have the shipped skills and docs speak about the user's project
* **toolkit:** have update put back the file that the hooks need to start
* **toolkit:** have update start no hook whose file is not there
* **toolkit:** init and a new project's own pages have no dash as punctuation
* **toolkit:** init has a new npm member installed from the workspace's root
* **toolkit:** init installs at the root only where npm knows the new member
* **toolkit:** init knows a new pnpm workspace, and asks for pnpm wherever it gives it
* **toolkit:** init leaves what a user's .gitignore decides as it was
* **toolkit:** init looks for the programs that the project will really use
* **toolkit:** init refuses what it cannot use, and says what helps
* **toolkit:** init's summary names the right count, tools and folder
* **toolkit:** install no uv for a spec-kit that init keeps
* **toolkit:** keep a Next.js project's sample test green when its home page changes
* **toolkit:** keep Biome off the agents' files and generated code in new projects
* **toolkit:** keep Biome off the VS Code settings that spec-kit writes for Copilot
* **toolkit:** keep Biome out of build output everywhere in a new monorepo
* **toolkit:** keep spec-kit from writing into .agents/ through an agent's linked folder
* **toolkit:** keep the Backend section true for kept files and for other agents
* **toolkit:** keep the list of edits off every link, not only its folder
* **toolkit:** keep the reviewers from reporting what is not a fault, or not checked
* **toolkit:** keep the user's dot folders out of init's first commit
* **toolkit:** keep the user's edits when spec-kit is refreshed, and name them
* **toolkit:** know the skills of spec-kit's extensions in a clone too
* **toolkit:** know the skills of spec-kit's extensions in a project for Codex
* **toolkit:** let --no-speckit alone leave uv out, and ask about uv only when it is needed
* **toolkit:** let /first-run and /session-end be typed in OpenCode and Gemini
* **toolkit:** let /security-review name dependency-auditor without a folder of Claude Code's
* **toolkit:** let `agents check` pass over the commands that spec-kit installs
* **toolkit:** let a project for Codex alone be checked and updated once it has spec-kit
* **toolkit:** let an Astro page use a component without failing the project's check
* **toolkit:** let component tests run in a new Next.js project on npm, pnpm or Yarn
* **toolkit:** let each shipped skill run only the commands that it names
* **toolkit:** let mobile and desktop projects build for production
* **toolkit:** make /first-run say what a project has today
* **toolkit:** make /gen-test run the one file it wrote, with every runner
* **toolkit:** make /gen-test write for the test runner that the project has
* **toolkit:** make a new npm monorepo that installs and runs
* **toolkit:** make a new project's own documents true
* **toolkit:** make no .agents/ in a project for Claude Code alone
* **toolkit:** make no member through a link where there is no workspace
* **toolkit:** make no project through a link that leads out of the folder init runs in
* **toolkit:** make the shipped subagents fit any project
* **toolkit:** name a change to spec-kit's own files that a refresh undoes
* **toolkit:** name a manifest or a package.json that cannot be one, instead of reading it
* **toolkit:** name dropped files in a project that agents migrate moved
* **toolkit:** name in SETUP.md the plugins that the script installs
* **toolkit:** name in the fidelity report what an agent cannot do with skills and subagents
* **toolkit:** name no path of a monorepo in /gen-test, and declare what new tests read
* **toolkit:** name only commands that a new project has, the tests included
* **toolkit:** name the agents scripts in projects for several agents
* **toolkit:** name the Claude Code version beside guard lines to add by hand
* **toolkit:** name the dropped files before update offers spec-kit
* **toolkit:** name the hook command only where it can work
* **toolkit:** name the license that a folder already has
* **toolkit:** name the newest toolkit in the line on how to upgrade spec-kit
* **toolkit:** name the skill when one in .agents/skills/ is not in the right form
* **toolkit:** OpenCode's guard judges its search tool as Claude Code's does
* **toolkit:** print the plugin step only where the script installs a plugin
* **toolkit:** put a new component where the project keeps its components
* **toolkit:** put a new monorepo's local env file where its app reads it
* **toolkit:** put the limits of /commit and /checkpoint first, and cut the stories
* **toolkit:** read a quote inside a quoted skill description as the quote alone
* **toolkit:** refuse a folder before init speaks of a download
* **toolkit:** refuse a link in .agents/ that leads to nothing, instead of generating without it
* **toolkit:** refuse a link in place of .agents/ before update plans anything
* **toolkit:** run a project's scripts with its own package manager in two skills
* **toolkit:** run Biome in the first quality gate of every yarn project
* **toolkit:** say how first-run setup starts in each agent that a project has
* **toolkit:** say in /first-run that a project's settings can let a command through
* **toolkit:** say in /first-run what it may run without asking
* **toolkit:** say in a member's README.md what its dev and build scripts do
* **toolkit:** say in both guides that update writes a deleted generated file again
* **toolkit:** say in update that the guards of kept settings do not refuse by themselves
* **toolkit:** say of an old project copy only what can go wrong
* **toolkit:** say only of the check that ran out of time that nothing is known
* **toolkit:** say that spec-kit is left out after a no to uv
* **toolkit:** say what a clone without the workflow's guards is like
* **toolkit:** say what a guard that cannot start does, and how to repair it
* **toolkit:** say what is so of the hooks without their package.json
* **toolkit:** say where the guards do not run
* **toolkit:** say which agent a spec-kit refresh leaves at another version
* **toolkit:** send people to update once they deleted what it lists
* **toolkit:** set spec-kit up in a project for Cursor or for Windsurf alone
* **toolkit:** set up the commit check in /first-run after an install without scripts
* **toolkit:** ship the Codex guide as it is written here, with its guards explained
* **toolkit:** spec-kit's commands for Gemini are named as Gemini CLI's
* **toolkit:** speckit refresh names the skills that Codex has twice
* **toolkit:** speckit refresh stops before a source with a fault, and an error ends with 1
* **toolkit:** start no filter of a repository's when agents migrate looks at old copies
* **toolkit:** state a new project's own facts in README.md and CONTRIBUTING.md
* **toolkit:** tell how an extra skill of spec-kit's gets its source
* **toolkit:** tell of a missing guard that the settings still start
* **toolkit:** the agents commands name the folder that has .agents/
* **toolkit:** the agents commands print no dash as punctuation
* **toolkit:** the Codex guide says where to run a patch in a shell
* **toolkit:** the command for a project's own copy names the package manager that update infers
* **toolkit:** the end-of-turn typecheck tells real errors, and each of them once
* **toolkit:** the fidelity report says that Antigravity takes no sse server
* **toolkit:** the file guards look where a link leads, and Claude Code's also at searches
* **toolkit:** the guards judge a bare search by the session's folder too
* **toolkit:** the guards judge a search without a path by the session's folder
* **toolkit:** the guards judge a search's path and glob together, and PowerShell's -Include
* **toolkit:** the guards know a generated file in two more places
* **toolkit:** the hooks leave files behind a linked list folder alone
* **toolkit:** the hooks run programs in the folder as the session names it
* **toolkit:** the public mirror has the files that its command line starts from
* **toolkit:** the shell guard also sees a search in a body between braces and one named rg.exe
* **toolkit:** the shell guard knows where a copy goes, and what PowerShell reads into a variable
* **toolkit:** the shell guard sees a read after do or then, and a secret folder without its slash
* **toolkit:** the shipped skills run their commands without a needless question
* **toolkit:** the steps for a lost .agents/ name Antigravity's file too
* **toolkit:** the warning on Codex's guards says what git really answered
* **toolkit:** update leaves what Claude Code may run without asking as the project has it
* **toolkit:** update marks the files with edits of yours among those it says you can delete
* **toolkit:** update names a git hook entry that reaches the repository around the project
* **toolkit:** update names the script that goes with a git hook entry
* **toolkit:** update reads a link with a whole path inside .agents/ as generate does
* **toolkit:** update reads every link inside .agents/ as agents generate does
* **toolkit:** update reads no settings in .agents/ through a link that leads out
* **toolkit:** update saves the git hooks of a project from an older toolkit
* **toolkit:** update says what agents generate says of the source
* **toolkit:** update still names the newer versions in a project from 0.4 or after agents migrate
* **toolkit:** update waits for npm's answer before it writes, not after
* **toolkit:** update's words are true for files it never wrote, and warn before generate
* **toolkit:** use the names that the makers use for two agents, Better Auth, and two plugins
* **toolkit:** warn of locked clones in an update too, and of a commit from one

### Changed

* **toolkit:** the folders of Git for Windows stand in platform.ts

## 0.6.3 (2026-12-23)

### Fixed

* **toolkit:** never write or read an agent file through a link that a repository brings
* **toolkit:** never write or read an agent file through a link that a repository brings

## 0.6.2 (2026-12-23)

### Added

* **toolkit:** add a dependency-free commit message check and per-clone hook setup
* **toolkit:** add outputease workflow
* **toolkit:** add the workflow-only setup core for Claude Code
* **toolkit:** add the workflow-only templates, allow list and payload classification
* **toolkit:** add workflow-only setup
* **toolkit:** install spec-kit for every chosen agent in workflow projects
* **toolkit:** let a workflow project add agents or spec-kit later
* **toolkit:** let the shared ritual skills run without a package manifest
* **toolkit:** list the workflow hook and permission counts in the facts export
* **toolkit:** offer Just the workflow as init's seventh answer
* **toolkit:** run the per-clone commit check setup from the workflow core
* **toolkit:** set up the workflow for Codex and OpenCode
* **toolkit:** teach outputease update the workflow-only record
* **toolkit:** vet twelve more tools for the approved list

### Fixed

* **toolkit:** do not promise files to every clone when git cannot read an ignore file
* **toolkit:** keep the rituals from reshaping a HANDOFF.md or TODO.md they did not create
* **toolkit:** never trust a project's names or place in the workflow commands
* **toolkit:** start no program that a repository names, whichever git command runs
* **toolkit:** stop update from writing through a planted link, and harden the workflow
* **toolkit:** take a list with spaces for --agents, and Ctrl+D as a cancel, in workflow setups
* **toolkit:** tell in the skills and public texts how a shared hooks folder is handled
* **toolkit:** tell on the first setup when a safety guard is off

## 0.6.1 (2026-12-10)

### Fixed

* **toolkit:** keep open-remainder entries and reference notes out of the retirement report (#118)

## 0.6.0 (2026-12-10)

### ⚠ BREAKING CHANGES

* **toolkit:** the emitter families mcp-json-servers and mcp-devin-json are removed from the agent-targets schema; Copilot now emits .mcp.json and windsurf .devin/mcp_config.json, and a leftover .vscode/mcp.json or .devin/config.json can be deleted by hand.
* **toolkit:** a neutral skill that sets disable-model-invocation: true now needs agents/openai.yaml with policy.allow_implicit_invocation: false; outputease update re-seeds the toolkit's own skills, and a project's own skill needs the two-line file.
* **toolkit:** the outputease-update, outputease-validate, outputease-validate-agents and outputease-validate-targets bins are removed; use outputease update and outputease validate <dataset> [path].
* **toolkit:** the tarball moves templates/.claude, templates/.codex and templates/.mcp.json under templates/payload/ (dot dropped), and detectPhantoms(kitPath) expects that layout. A toolkit CLI at 0.4.9 or older that runs outputease update against this release finds no payload, reports the project in sync and prints the upgrade nudge; run outputease upgrade first.
* **toolkit:** outputease update no longer downloads the latest package; run outputease upgrade first to get newer templates. The OUTPUTEASE_NPM_REGISTRY and OUTPUTEASE_TOOLKIT_PACKAGE overrides are removed.
* **toolkit:** markers written by this release carry scaffold and files keys; toolkit CLIs at 0.4.9 or older reject them as schema-invalid. Run outputease upgrade first.
* **toolkit:** AgentStackEntry no longer has componentCounts, and data/agent-stacks.schema.json drops the field. Every exclusionGroup is now null.
* **toolkit:** AgentStackEntry.mcpConfig is now a union on type: command/args/env exist only on stdio entries, url/headers only on http and sse entries.
* **toolkit:** the CLI requires Bun 1.3.3 or later (the first release with --no-env-file); older Bun exits with an upgrade hint.

### Added

* **toolkit:** add FFmpeg to the dev-stacks dataset
* **toolkit:** drop caveman, i-have-adhd and the built-in duplicates from the plugin offer
* **toolkit:** give multi-agent scaffolds agents:generate, agents:check and a CI drift job
* **toolkit:** let agent-stacks declare hosted HTTP MCP servers
* **toolkit:** let the marker carry unknown keys and record cli-tool projects as cli
* **toolkit:** move the content-site preset to Astro 7 with the Tailwind v4 Vite plugin
* **toolkit:** offer two security plugins and chrome-devtools-mcp, add astro-docs, host supabase
* **toolkit:** point Copilot and Devin MCP at the files they read and refresh the harness rows
* **toolkit:** prompt before pushes and pull requests in Codex and OpenCode
* **toolkit:** read scaffold version floors from one table and bump them
* **toolkit:** rebuild update from the installed templates against a per-file baseline
* **toolkit:** record scaffold inputs and written-file hashes in the .outputease marker
* **toolkit:** report unenforced skill scoping, deny scoped skills in OpenCode, add a guards row
* **toolkit:** scaffold Claude agent context by default in preset mode
* **toolkit:** ship one outputease bin and fold the validators into outputease validate
* **toolkit:** ship the Codex and OpenCode guard copies to their scaffolds
* **toolkit:** tie Codex implicit invocation to disable-model-invocation
* **toolkit:** vet glTF Transform, meshoptimizer, subset-font, compiler-rs and EA IRIS

### Fixed

* **toolkit:** accept only a canonical quoted-heredoc patch in Codex shell commands
* **toolkit:** add the Oxford comma to security-guidance's purpose
* **toolkit:** advance an agent-less project's marker on update
* **toolkit:** advertise only the preset directories the scaffold creates
* **toolkit:** apply the Principle III tasks note only where the project's constitution declares it
* **toolkit:** ask before pushes and deny env file reads in scaffold settings
* **toolkit:** build the refusal's --targets command only from agent ids the toolkit knows
* **toolkit:** complete the desktop-app preset so Tauri 2 projects compile
* **toolkit:** complete the mobile-app preset so Capacitor 8 projects build
* **toolkit:** configure only what a preset installs, and install its variants' backend SDKs
* **toolkit:** correct FFmpeg's pixel-exact video formats in dev-stacks
* **toolkit:** correct renamed, retired, archived and over-forced dev-stacks rows
* **toolkit:** cover spec-kit's SPEC_CONFLICT renumbering and fail when no numbering patch applied
* **toolkit:** deny simple-git-hooks' build script in pnpm scaffolds so pnpm 12 installs
* **toolkit:** depend on zod by caret range, drop its peer entry and the @types/diff stub
* **toolkit:** end the app README's Scripts table before Tech Stack and list check and test
* **toolkit:** end the no-git rebuild steps by dropping the marker's stale baseline
* **toolkit:** evaluate dev-stacks conditions when resolving a stack, reject unreachable rows
* **toolkit:** fail closed on OpenCode patch and path shapes the guard cannot read
* **toolkit:** fail closed on shell-delivered patches the Codex hooks cannot check
* **toolkit:** find generated files from the edited file's own checkout
* **toolkit:** give every package manager a test runner, a sample test and explicit TypeScript types
* **toolkit:** give yarn scaffolds the node-modules linker, Yarn's ignores and a postinstall hook
* **toolkit:** ignore --backend on presets without a backend choice
* **toolkit:** infer a legacy Claude scaffold only from files the toolkit alone writes
* **toolkit:** infer bun-cli for a 0.4.x CLI tool its marker calls a library
* **toolkit:** install scaffold plugins per project and name the script in next steps
* **toolkit:** keep a local change quietly when the toolkit has nothing new for that file
* **toolkit:** keep an existing .specify/ at init unless --force
* **toolkit:** keep every requested agent target when two targets share an output file
* **toolkit:** keep existing files on init and never overwrite .env or instruction files
* **toolkit:** keep prepare for a standalone yarn CLI too, since a CLI is published
* **toolkit:** keep prepare for a standalone yarn library so consumers never run the hook
* **toolkit:** keep project .env files out of the CLI and ask before installing Bun
* **toolkit:** keep the commit hook and automation deps out of a monorepo's apps/web
* **toolkit:** keep the mirror's package.json scripts to files the mirror ships
* **toolkit:** keep update's dry run prompt-free and its --verbose lines true to the run
* **toolkit:** key the OpenCode shell patch check on the header colon, as Codex does
* **toolkit:** let the preset smoke install pnpm scaffolds without a lockfile
* **toolkit:** limit the launcher's execute-bit check to the PATH probe
* **toolkit:** make install.sh upgrade a Bun below 1.3.3 and fail when the CLI cannot start
* **toolkit:** make scaffold scripts call binaries directly so npm and pnpm can run them
* **toolkit:** make the backend hints name only what each backend installs
* **toolkit:** make the Codex file hooks read apply_patch file headers
* **toolkit:** make the library preset's build emit dist and its clean script cross-platform
* **toolkit:** make the update summary match what ran and make --verbose list each file
* **toolkit:** merge missing ignore rules into existing .gitignore and list dry-run forced overwrites
* **toolkit:** name both targets in the exit-4 emit conflict message
* **toolkit:** name the installed toolkit's template, not "upstream", in update's conflict prompt
* **toolkit:** name the real spec-kit start command in the scaffold summary
* **toolkit:** name the skill when its agents/openai.yaml is malformed
* **toolkit:** never overwrite or follow a link when agents migrate writes its record
* **toolkit:** never write or merge through a symlink when scaffolding into an existing directory
* **toolkit:** never write through a symlinked path during update
* **toolkit:** pass over an old Bun in ~/.bun/bin and name the Bun the floor refuses
* **toolkit:** pin scaffold CI to node24 actions by SHA, Node 24 and an exact packageManager
* **toolkit:** pin the launcher's Bun config and treat EOF at the install prompt as no
* **toolkit:** port the OpenCode guard to the OpenCode 2 plugin API and tool names
* **toolkit:** pre-approve the installed biome on yarn and pnpm scaffolds
* **toolkit:** preflight a Node preset for Node.js and pnpm, not Bun
* **toolkit:** print the yarn simple-git-hooks step for every yarn root init scaffolds
* **toolkit:** publish agent-stacks' https rule as a JSON Schema pattern
* **toolkit:** put agents migrate's record at the repo root and its OutputEase profile behind a flag
* **toolkit:** read .agents/ as the neutral source only when it has a manifest or instructions
* **toolkit:** read apply_patch through line continuations and bracket globs
* **toolkit:** rebuild a lost neutral source for the recorded targets, not migrate's default set
* **toolkit:** refuse a multi-agent init that would keep files its manifest generates
* **toolkit:** refuse a non-canonical shell command that runs apply_patch
* **toolkit:** refuse any shell command that names apply_patch, however quoted
* **toolkit:** refuse to update a project a newer toolkit last updated
* **toolkit:** remove run-created directories recursively on rollback
* **toolkit:** report a Node preset's own runtime prerequisites, not Bun
* **toolkit:** resolve Bun to an absolute PATH entry, never the bare name
* **toolkit:** resolve the plugin picker's stack without an inapplicable --backend
* **toolkit:** resolve update's project root with realpathSync, as the writer does
* **toolkit:** roll back only the directories a scaffold run created
* **toolkit:** run batch typecheck only in the project checkout or its own worktrees
* **toolkit:** run batched tests like their package, one edits ledger per session
* **toolkit:** run scaffolded MCP servers through the project's own package runner
* **toolkit:** run the secret shell guard on the PowerShell tool too
* **toolkit:** run the toolkit through the package runner in the scaffold's SETUP.md
* **toolkit:** say a legacy update restores missing files, and log its effective backend
* **toolkit:** ship the Tauri icons on every render path that emits src-tauri
* **toolkit:** size the Codex project_doc_max_bytes from the AGENTS.md it bounds
* **toolkit:** skip a non-executable bun on PATH in the launcher
* **toolkit:** stop update from waiting on the npm version check before it renders
* **toolkit:** stop workspace scopes from setting up a nested spec-kit by default
* **toolkit:** tell a project with a hand-made .agents/ to move it aside before agents migrate
* **toolkit:** tell the user to run update after a successful upgrade
* **toolkit:** treat plugin enablement in .claude/settings.json as the user's
* **toolkit:** typecheck the worktree copy of an edited package
* **toolkit:** update a project with .agents/ through its neutral source and manifest targets
* **toolkit:** update the staleness audit and agents help for the new MCP files
* **toolkit:** write the Codex policy file when agents migrate converts a locked skill

### Changed

* **toolkit:** delete dead scripts and two unused helpers
* **toolkit:** drop agent-stacks componentCounts and the unenforced reviewer group
* **toolkit:** drop the dead spec-kit Codex seed copy and name the .codex/skills path for Codex
* **toolkit:** retire the manual Codex fitness audit and unused workflow-contract exports
* **toolkit:** share the runtime prerequisite swap between preflight and facts
* **toolkit:** ship the payload under templates/payload, not templates/.claude
* **toolkit:** strip every repo-only MCP server from the payload, not just notion

## 0.5.0 (not published)

0.5.0 was not published to npm. Every change listed for it shipped in 0.6.0 above.

## 0.4.10 (2026-11-30)

### Added

* **toolkit:** add FFmpeg to the dev-stacks dataset

### Fixed

* **toolkit:** correct FFmpeg's pixel-exact video formats in dev-stacks
* **toolkit:** run batched tests like their package, one edits ledger per session

## 0.4.9 (2026-10-15)

### Fixed

* **toolkit:** sync the exact git allow rules into the template mirror

## 0.4.8 (2026-10-15)

### Fixed

* **toolkit:** guard the voice summary mirrors in validate:docs
* **toolkit:** name every supported agent in the update summary and READMEs
* **toolkit:** sync the git branch force-delete ask rules into the template mirror
* **toolkit:** sync the git branch rename and copy ask rules into the template mirror
* **toolkit:** sync the narrowed git allow rules into the template mirror

## 0.4.7 (2026-09-23)

### Fixed

* **toolkit:** classify qrcode-svg in the vendor disclosure roster
* **toolkit:** dataset rows, /dev-check CI parity, update's interactive path, install cache key (#100)
* **toolkit:** heal generated agent configs, sync templates, and bake install facts
* **toolkit:** key the source-staleness ledger by session id
* **toolkit:** let the source-staleness hooks read payloads over 10 KB
* **toolkit:** raise the batched Stop hooks' stdin cap and guard the class
* **toolkit:** register the per-session read-ledger folder and ignore it in scaffolds
* **toolkit:** route NotebookEdit to the source-staleness ledger
* **toolkit:** write the source-staleness ledger atomically

## 0.4.6 (2026-09-12)

### Fixed

* **toolkit:** tooling audit phase 1, the toolkit half (#96)

## 0.4.5 (2026-09-03)

### Added

* **toolkit:** guard the privacy vendor list against dependency drift

### Fixed

* **toolkit:** close seven review findings in the vendor guard
* **toolkit:** close three gaps in the vendor guard found on review
* **toolkit:** derive vendor-guard backing from real deps, not the map
* **toolkit:** narrow leg 1b's unbacked-provider message to its scope

## 0.4.4 (2026-08-25)

### Added

* **toolkit:** offer i-have-adhd as a selectable output-style plugin
* **toolkit:** report the scaffolded payload from the facts export

### Fixed

* **toolkit:** heal generated agent configs, sync templates, and bake install facts
* **toolkit:** make every agent-stack entry reachable, and keep it that way
* **toolkit:** raise the CLAUDE.md size guard 760 -&gt; 810

## 0.4.3 (2026-08-06)

### Fixed

* **toolkit:** make a freshly scaffolded project pass its own quality gate

## 0.4.2 (2026-08-06)

### Added

* **toolkit:** export what the package contains as facts

### Fixed

* **toolkit:** make the spec-kit channel survive an upgrade (spec 010 US3)

### Changed

* **toolkit:** register CLI commands from one declarative list

## 0.4.1 (2026-07-26)

### Fixed

* **toolkit:** correct test comment for manifest serialization accuracy
* **toolkit:** give the pwsh numbering tests a timeout that fits a cold PowerShell
* **toolkit:** recognize always() inside a YAML block-scalar condition

## 0.4.0 (2026-07-25)

### ⚠ BREAKING CHANGES

* **toolkit:** the tarball no longer ships .specify/ or the spec-kit skill bodies. Scaffolds fetch spec-kit from upstream at the pinned ref; existing projects run `outputease speckit refresh` once after upgrading.

### Added

* **toolkit:** add an optional advisory specKit field to the marker schema
* **toolkit:** add anchored overlay engine for spec-kit scripts
* **toolkit:** add applyOverlayToDir and verifyOverlay with fail-loud contract
* **toolkit:** add buildEnvExample stack-aware generator
* **toolkit:** add caveman plugin to agent-stacks dataset
* **toolkit:** add clientPrefix route-to-prefix helper
* **toolkit:** add ensureSpecKit and move the spec-kit toolchain to src/speckit
* **toolkit:** add nullable marketplace field to agent-stacks schema
* **toolkit:** add optional env field to dev-stacks entry schema
* **toolkit:** add outputease speckit init/refresh/verify
* **toolkit:** add SpecKitResult schema and carry it on PostInstallResult
* **toolkit:** add stripNotionServer template transform
* **toolkit:** inject stack-aware environment example, drop static stub
* **toolkit:** interactive optional-plugin picker at init
* **toolkit:** offer a spec-kit refresh at the end of outputease update
* **toolkit:** overlay rules R1/R2 for core spec-kit numbering scripts
* **toolkit:** overlay rules R3/R4 for the spec-kit git extension
* **toolkit:** pin the spec-kit upstream ref in src/speckit/pin.ts
* **toolkit:** pin the upstream spec-kit ref in src/speckit/pin.ts
* **toolkit:** populate env metadata on 9 core dev-stacks tools
* **toolkit:** rebuild the codex spec-kit skill surface from installed upstream
* **toolkit:** render selectable plugins as optional block in install script
* **toolkit:** report overlay and codex-bridge status in the scaffold summary
* **toolkit:** stop vendoring github/spec-kit in the published payload
* **toolkit:** validate marketplace against installCommand suffix

### Fixed

* **toolkit:** add an inline design fallback to develop-idea
* **toolkit:** add third-party notice for vendored github/spec-kit
* **toolkit:** answer T5's PTY prompts positionally so new prompts can't desync it
* **toolkit:** constrain marketplace to owner/repo slug, add review-followup tests
* **toolkit:** drop .specify from both outputease update scopes
* **toolkit:** drop dead-out-of-box github MCP server from scaffold default
* **toolkit:** emit speckit-archive only when spec-kit is chosen
* **toolkit:** exempt git-ignored untracked files from the extra-file tripwire
* **toolkit:** first-run follow-ups — accurate env/MCP onboarding docs
* **toolkit:** gate shipped INDEX spec-kit routes on outputease speckit init
* **toolkit:** handle install failure in first-run skill (no false "done")
* **toolkit:** hedge every superpowers reference on installation
* **toolkit:** honor a threaded leaf in runInit
* **toolkit:** keep third-party caveman skills out of the published payload
* **toolkit:** make quickstart's develop-idea delegation conditional
* **toolkit:** make shipped workflow docs conditional on spec-kit install
* **toolkit:** make superpowers a selectable, recommended plugin
* **toolkit:** point LICENSE and both READMEs at THIRD-PARTY-NOTICES.md
* **toolkit:** reconcile library env-example test and design doc with always-included Sentry
* **toolkit:** rename resume skill to continue, avoiding native /resume clash
* **toolkit:** retire orphaned THIRD-PARTY-NOTICES.md
* **toolkit:** ship THIRD-PARTY-NOTICES.md in the npm tarball
* **toolkit:** ship THIRD-PARTY-NOTICES.md in the public mirror tree
* **toolkit:** stop pinning superpowers skill IDs in the codex fitness audit
* **toolkit:** strip notion MCP server from the published payload
* **toolkit:** sync capture skill + INDEX from updated root assets
* **toolkit:** sync templates from updated root assets
* **toolkit:** thread the interactive leaf into runInit
* **toolkit:** wire source-staleness hooks into the scaffold settings eta

### Changed

* **toolkit:** delegate post-install spec-kit setup to ensureSpecKit
* **toolkit:** lift maybeRegenerate into src/agents/regenerate.ts
* **toolkit:** rename per-file overlay schema to OverlayOutcomeRecord

## 0.3.5 (2026-07-12)

### Fixed

* **toolkit:** harden codex superpowers fallback
* **toolkit:** treat .last-reads ledger as ephemeral (gitignore + template-exclude + drift-check)

## 0.3.4 (2026-07-08)

### Added

* **toolkit:** add first-run discovery block to scaffold CLAUDE.md
* **toolkit:** add guided first-run onboarding skill
* **toolkit:** gitignore the first-run marker in scaffolds
* **toolkit:** nudge first-run setup in post-scaffold summary

### Fixed

* **toolkit:** qualify /quickstart reference in first-run block for non-Claude targets
* **toolkit:** target-neutral first-run hand-off copy + stricter desc test

## 0.3.3 (2026-07-07)

### Added

* **toolkit:** add codex workflow guide
* **toolkit:** add detectInstallMethod for the upgrade command
* **toolkit:** add stalenessNudge for outputease update
* **toolkit:** add upgradeAction self-update command logic
* **toolkit:** define agent workflow contract
* **toolkit:** emit codex spec-kit adapters
* **toolkit:** recognize target-native agent workflows
* **toolkit:** register outputease upgrade command
* **toolkit:** register safe hooks in scaffolded settings.json
* **toolkit:** share lifecycle instructions across agents
* **toolkit:** warn on outputease update when the CLI binary is behind latest

### Fixed

* **toolkit:** align codex workflow contract with checklist
* **toolkit:** dedupe codex fidelity adapter rows
* **toolkit:** drop internal spec ref from generated fidelity report
* **toolkit:** enforce codex primary workflow parity
* **toolkit:** gate codex target-native fidelity on adapters
* **toolkit:** gate Windows-launcher remediation line on win32
* **toolkit:** keep codex workflow warnings non-required
* **toolkit:** preserve codex spec-kit adapters in scaffolds
* **toolkit:** promote codex adapter-backed neutral workflows
* **toolkit:** repair broken scaffold templates
* **toolkit:** repair dangling references to excluded assets
* **toolkit:** require codex guide for neutral target-native fidelity
* **toolkit:** stop shipping OutputEase-internal identifiers to scaffolds

### Changed

* **toolkit:** extract fetchLatestVersion metadata fetch from fetchTarball
* **toolkit:** lift compareSemver into shared src/version/compare
* **toolkit:** share clonedEnvSinglePath env helper across scaffold + upgrade

## 0.3.2 (2026-07-04)

### Fixed

* **toolkit:** make renderSummary env-injectable for deterministic tests

## 0.3.1 (2026-07-03)

### Added

* **toolkit:** .agents-aware outputease update (refresh source + regen) (008 T058/T059)
* **toolkit:** add gitignore-sync and migration-branch guard hooks
* **toolkit:** agent-agnostic generation engine + migration (008 US1)
* **toolkit:** deepen /security-review with surface-pass fan-out and scanner probing
* **toolkit:** drift guards for the neutral-source model (008 US3)
* **toolkit:** expand checkpoint/session-end/maintenance hygiene steps
* **toolkit:** fidelity report for multi-agent translation (008 US2)
* **toolkit:** fold Claude scaffold into neutral generator + init --agents (008 T056-T057)
* **toolkit:** IDE-bucket emitters + user-global apply (008 US4 engine)
* **toolkit:** make /security-review, /dev-check, /release-recover model-invocable
* **toolkit:** MULTI_AGENT_UPDATE_SCOPE for .agents-aware update (008 T059)
* **toolkit:** session-doc hygiene CI checks + one-time HANDOFF/TODO prune
* **toolkit:** tarball fold-input guard + spec-kit primary integration (008 T060-T061)
* **toolkit:** upgrade spec-kit to v0.12.3

### Fixed

* **toolkit:** agents check/generate default to manifest targets, not phase (008 T063)
* **toolkit:** exclude hygiene skill from templates; strip its routing tails
* **toolkit:** guard outputease update against multi-agent projects (008)
* **toolkit:** keep shipped templates free of OE-internal agent references
* **toolkit:** make npm-only installs work — Node launcher bins bootstrap Bun
* **toolkit:** prompt for project name on TTY when preset given without one
* **toolkit:** repair windows-e2e T4/T5 harness defects masking real results
* **toolkit:** restore spec-kit intro line dropped in scaffolded CLAUDE.md
* **toolkit:** scaffolded CLAUDE.md carries process-skill routing (payload coherence)
* **toolkit:** self-guard validate:docs skill steps outside the monorepo
* **toolkit:** strip PSModulePath when spawning PowerShell 5.1 for uv install
* **toolkit:** sync templates from updated root assets
* **toolkit:** sync templates from updated root assets
* **toolkit:** sync templates from updated root assets
* **toolkit:** update exits non-zero when .agents regeneration fails (008)

### Changed

* **toolkit:** factor materializeToolkitSource from the scaffold fold (008)

## 0.3.0 (2026-06-23)

### ⚠ BREAKING CHANGES

* **toolkit:** the package barrel no longer re-exports the legacy mutating pipeline. Removed public exports: runFileOperations, pruneFiles, FILE_MANIFEST, processOrRemove, OR_REMOVE_FLAGS, replaceTokens. These were orphaned when the 0.2.0 Eta scaffolder replaced the 6-phase pipeline; they were called by nothing, had no tests, and re-implemented logic the live scaffolder already owns (file-pruner's INDEX-row cleaner even carried a latent basename-substring over-match bug).

### Added

* **toolkit:** add scaffold preflight checks for native project types
* **toolkit:** remove orphaned 0.2.0 pipeline, narrow barrel, de-duplicate audit/loader code

### Fixed

* **toolkit:** add not-found.tsx to web-app/next scaffold (Next 15 prerender)
* **toolkit:** align dataset SDK categorization and MCP version tags
* **toolkit:** bump scaffold automation dep to ^0.2.1 (was stale ^0.0.1)
* **toolkit:** bump scaffold to Next 16 + complete App Router error story
* **toolkit:** correct validator false-positives and wire tree+preset validation into CI
* **toolkit:** derive Windows system paths from env instead of hardcoding C:
* **toolkit:** exclude scheduled_tasks.lock from template sync
* **toolkit:** honor --pm= form, run nameless presets non-interactively, unify name validation
* **toolkit:** prevent scaffold/update data loss on overwrite + interrupt
* **toolkit:** surface uv install diagnostics; honor execution policy and known PATH
* **toolkit:** verify update tarball integrity and reject symlinked staged entries
* **toolkit:** windows-e2e scenarios run under PS 5.1 via GetNewClosure

### Changed

* **toolkit:** exclude OE-internal payload + generalize scaffold scope (Wave B)

## 0.2.4 (2026-05-26)

## 0.2.3 (2026-05-22)

### Added

* **toolkit:** Windows E2E harness + --preset skip platform tree

### Fixed

* **toolkit:** drop unused biome suppressions; type leaf var explicitly

## 0.2.2 (2026-05-21)

### Fixed

* **toolkit:** biome format on post-install.ts
* **toolkit:** restore monorepo repository.url for npm provenance

### Changed

* **toolkit:** split monolithic init.ts into command + shared modules

## 0.2.1 (2026-05-18)

### Added

* **toolkit:** add agent-stacks dataset and rename CLI to `outputease`
* **toolkit:** add curl-pipe-sh installer + e2e smoke gated by env
* **toolkit:** add setup skill for post-scaffolding automation
* **toolkit:** add setup wrapper scripts and update dataset URLs
* **toolkit:** add static template files and staleness-audit skill
* **toolkit:** CLI scaffolding — full implementation (T001-T064)

### Fixed

* **toolkit:** extract via system tar — npm tar v7 drops files under Bun-Windows
* **toolkit:** move toolkit.config.json into templates/root/ for scaffolding
* **toolkit:** pin bun and node type defs for CI isolated linker

### Changed

* **toolkit:** switch update fetch to npm registry; add sourcePrefix

## 0.2.0 (2026-05-18)

### Added

* **toolkit:** first npm publish — distributed as `@outputease/toolkit` on the public npm registry. Install via `bunx @outputease/toolkit init`, `bun add -g @outputease/toolkit`, or `curl -fsSL https://toolkit.outputease.com/install.sh | sh`
* **toolkit:** `outputease update` command — non-destructive, atomic refresh of `.claude/`, `.specify/`, and toolkit-owned root configs; fetches `@latest` tarball from the npm registry (two-step: metadata then tarball); interactive conflict prompts (overwrite/skip/view-diff/apply-all/skip-all); non-TTY skips by default; exit codes per contract (0/1/2/3/4/5)
* **toolkit:** `.outputease` marker file written at scaffold time — Zod-strict schema with toolkitVersion, scaffoldedAt, projectType, scaffoldSeed
* **toolkit:** `.ignore` template (Claude Code ignore file) + `.env.local` template in scaffolded projects
* **toolkit:** brand truecolor CLI rendering — 24-bit ANSI escapes for OutputEase brand hex values with `NO_COLOR` graceful fallback

### Changed

* **toolkit:** Claude Code templates synced from live monorepo — full 17-skill / 11-command / 7-hook surface plus `.specify/` extensions tree, replacing the older curated subset; scaffolded projects now get the same Claude experience as the OE dev workflow
* **toolkit:** preset ids renamed `saas*` → `web-app*`; user-facing "SaaS" terminology replaced with "Web App"
* **toolkit:** `templates/claude/` renamed to `templates/.claude/`; npm tarball ships `templates/.claude/`, `templates/.specify/`, `templates/.mcp.json` at the target update paths. `UPDATE_SCOPE.sourcePrefix` maps tarball layout to project layout

### Removed

* **toolkit:** deprecated `runPipeline` export — replaced by the Eta-based scaffolder in `src/cli/init.ts` which fills CLI-resolvable placeholders at scaffold time. The 6-phase pipeline (LOAD/PRUNE/REMOVE/REPLACE/OPERATE/VALIDATE) is no longer needed post-scaffold

## 0.0.3 (2026-05-14)

## 0.0.2 (2026-04-22)

### Added

* **toolkit:** add agent-stacks dataset and rename CLI to `outputease`
* **toolkit:** add setup skill for post-scaffolding automation
* **toolkit:** add setup wrapper scripts and update dataset URLs
* **toolkit:** add static template files and staleness-audit skill
* **toolkit:** CLI scaffolding — full implementation (T001-T064)

### Fixed

* **toolkit:** move toolkit.config.json into templates/root/ for scaffolding
* **toolkit:** pin bun and node type defs for CI isolated linker

## Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
