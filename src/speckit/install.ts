import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { homedir, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { editedGeneratedFiles, type GeneratedFile, MANIFEST_PATH } from "../agents/generate";
import { readGeneratedRecord } from "../agents/record";
import { maybeRegenerate } from "../agents/regenerate";
import { refuseInTests } from "../installer-guard";
import { MOST_BYTES, MOST_CONFIG_BYTES, readPlainFile } from "../plain-file";
import {
  clonedEnvSinglePath,
  envWithKnownGitDirs,
  knownGitInstallDirs,
  PORTABLE_GIT_DIRNAME,
  systemTarBin,
} from "../platform";
import { escapesTarget } from "../scaffold/writer";
import type { SpecKitResult } from "../schema/scaffold";
import { hasNeutralSource } from "../update/neutral-source";
import { type WorkflowAgent, workflowAgentSchema } from "../workflow/allow-list";
import { bridgeSpecKit } from "../workflow/bridge";
import { asLines, printable } from "../workflow/printable";
import { setActiveAgent } from "./active-agent";
import { BEHIND_LINK, bridgeSpecKitSkillsToCodex, readSpecKitSkill } from "./codex-bridge";
import { EVENTS_FILE, isSpecKitThere, turnEventsOff } from "./events";
import { codexTwice, leftBehind, watchCommands } from "./left-behind";
import { canBeSpecKits, linksInTheWay } from "./links";
import { watchGeneratedFiles, watchSpecKitFiles } from "./lost-changes";
import {
  applyOverlayToDir,
  numberingCoverageError,
  verifyOverlay,
  WORKFLOW_OVERLAY_RULES,
} from "./overlay";
import { SPECKIT_REF, specKitInstallArgs, specKitInstallSpec } from "./pin";
import { skillsInPlace } from "./records";

/**
 * Env for spawning the `powershell` binary (Windows PowerShell 5.1).
 *
 * A PowerShell 7 parent — GitHub Actions `pwsh` steps, modern terminals —
 * exports a PSModulePath pointing at PS7 module directories. A spawned 5.1
 * inherits it and can no longer autoload its own core modules: the uv
 * installer's `Get-ExecutionPolicy` call dies with "the module could not be
 * loaded" (Microsoft.PowerShell.Security resolves to the PS7 copy first).
 * Strip the variable so 5.1 rebuilds its default module path. PYTHONUTF8
 * keeps any Python/rich output in the installer from crashing on cp1252.
 */
export function windowsPowerShellEnv(): NodeJS.ProcessEnv {
  const env = clonedEnvSinglePath();
  env.PYTHONUTF8 = "1";
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PSMODULEPATH") {
      delete env[key];
    }
  }
  return env;
}
/**
 * Detect the shell script type for `specify init --script`.
 * Windows → "ps" (PowerShell), Unix → "sh"
 */
export function detectScriptType(): "sh" | "ps" {
  return platform() === "win32" ? "ps" : "sh";
}

/**
 * Check if uv is available — searches PATH plus the known install dirs
 * (`~/.local/bin`, `~/.cargo/bin`) so detection works in the same Node
 * process that just ran `installUv()`, before any new shell has picked
 * up the persistent PATH update.
 */
export function isUvAvailable(): boolean {
  try {
    const result = spawnSync("uv", ["--version"], {
      stdio: "pipe",
      timeout: 10_000,
      env: envWithKnownUvDirs(),
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

/**
 * Check if the specify CLI is available on PATH.
 */
export function isSpecifyAvailable(): boolean {
  try {
    const result = spawnSync("specify", ["--help"], {
      stdio: "pipe",
      timeout: 10_000,
      env: envWithUvBin(),
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

/**
 * Known directories where the official uv installer places uv.exe / uv.
 * Used as fallbacks when uv isn't on PATH yet (i.e., right after install
 * before any new shell has picked up the persistent PATH update).
 */
function knownUvInstallDirs(): string[] {
  const home = homedir();
  return [join(home, ".local", "bin"), join(home, ".cargo", "bin")];
}

/**
 * Check whether winget itself is available. Windows Sandbox and some minimal
 * Windows images ship without it.
 */
function isWingetAvailable(): boolean {
  if (platform() !== "win32") return false;
  try {
    const r = spawnSync("winget", ["--version"], { stdio: "pipe", timeout: 10_000 });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * Check whether a git executable is available on PATH.
 */
export function isGitAvailable(): boolean {
  try {
    const result = spawnSync("git", ["--version"], {
      stdio: "pipe",
      timeout: 10_000,
      env: envWithKnownGitDirs(),
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

/**
 * Install Git for Windows via winget. No-op on non-Windows platforms.
 * Returns true if git is available after the attempt.
 */
export function installGitViaWinget(): boolean {
  refuseInTests("Git, with winget");
  if (platform() !== "win32") return false;
  if (!isWingetAvailable()) return false;
  spawnSync(
    "winget",
    [
      "install",
      "--id",
      "Git.Git",
      "--silent",
      "--accept-source-agreements",
      "--accept-package-agreements",
      "--source",
      "winget",
    ],
    { stdio: "pipe", timeout: 300_000 },
  );
  // winget exits non-zero on "already installed" too — re-detect rather than trust exit code.
  return isGitAvailable();
}

/**
 * Fallback Git installer for environments without winget (e.g. Windows Sandbox).
 * Downloads MinGit (PortableGit, lighter than full Git for Windows) from the
 * official git-for-windows GitHub release and extracts it via the OS-shipped
 * tar.exe (bsdtar handles .zip on Win10+).
 *
 * Layout of MinGit zip:
 *   <root>/cmd/git.exe       <- needs to be on PATH
 *   <root>/mingw64/...
 *
 * Persisted at `%USERPROFILE%\.outputease-portable-git\` so subsequent runs of
 * the toolkit detect it via `knownGitInstallDirs()` without re-downloading.
 */
export async function installPortableGitOnWindows(): Promise<boolean> {
  refuseInTests("Git, from GitHub");
  if (platform() !== "win32") return false;

  try {
    // 1. Resolve the latest MinGit-*-64-bit.zip asset from GitHub releases.
    const releaseRes = await fetch(
      "https://api.github.com/repos/git-for-windows/git/releases/latest",
      { headers: { "User-Agent": "outputease-toolkit", Accept: "application/vnd.github+json" } },
    );
    if (!releaseRes.ok) return false;
    const release = (await releaseRes.json()) as {
      assets: Array<{ name: string; browser_download_url: string }>;
    };
    const asset = release.assets.find(
      (a) => /^MinGit-.*-64-bit\.zip$/i.test(a.name) && !a.name.toLowerCase().includes("busybox"),
    );
    if (!asset) return false;

    // 2. Download zip to a temp file.
    const zipRes = await fetch(asset.browser_download_url);
    if (!zipRes.ok) return false;
    const buf = Buffer.from(await zipRes.arrayBuffer());
    const tmpZip = join(tmpdir(), `oe-mingit-${Date.now()}.zip`);
    await writeFile(tmpZip, buf);

    // 3. Extract via bsdtar (Windows 10/11 ships tar.exe at System32).
    const dest = join(homedir(), PORTABLE_GIT_DIRNAME);
    await mkdir(dest, { recursive: true });
    const extract = spawnSync(systemTarBin(), ["-xf", tmpZip, "-C", dest], {
      stdio: "pipe",
      timeout: 180_000,
    });
    await rm(tmpZip, { force: true });
    if (extract.status !== 0) return false;

    // 4. Verify git.exe is reachable via the augmented PATH.
    return isGitAvailable();
  } catch {
    return false;
  }
}

/** Puts Git on a Windows machine that has none, the one way or the other. Elsewhere there is no way. */
export async function installGit(): Promise<boolean> {
  return installGitViaWinget() || (await installPortableGitOnWindows());
}

/**
 * Build a PATH-augmented env containing known uv install dirs but WITHOUT
 * invoking uv (avoids recursion with envWithUvBin / getUvToolBinDir).
 */
function envWithKnownUvDirs(): NodeJS.ProcessEnv {
  const env = clonedEnvSinglePath();
  if (platform() === "win32") env.PYTHONUTF8 = "1";
  const sep = platform() === "win32" ? ";" : ":";
  const dirs = knownUvInstallDirs();
  env.PATH = `${dirs.join(sep)}${sep}${env.PATH ?? ""}`;
  return env;
}

/**
 * Get the directory where uv installs tool binaries.
 * Returns null if uv is not available or the command fails.
 */
function getUvToolBinDir(): string | null {
  try {
    const result = spawnSync("uv", ["tool", "dir", "--bin"], {
      stdio: "pipe",
      timeout: 10_000,
      // PATH may not include uv yet (fresh install, current shell stale).
      env: envWithKnownUvDirs(),
    });
    if (result.status === 0) {
      return result.stdout.toString().trim();
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Build a copy of process.env with uv's tool bin dir prepended to PATH.
 * After `uv tool install`, binaries live in uv's tool bin dir which may not
 * be on the current process's PATH (shell profile changes only take effect
 * in new sessions).
 */
export function envWithUvBin(): NodeJS.ProcessEnv {
  const env = clonedEnvSinglePath();

  // Force UTF-8 on Windows so Python's `rich` library doesn't crash
  // trying to encode Unicode banner characters through cp1252.
  if (platform() === "win32") {
    env.PYTHONUTF8 = "1";
  }

  const sep = platform() === "win32" ? ";" : ":";

  // Prepend uv's well-known install dirs AND Git's well-known install dirs.
  // Required after a fresh `installUv()` / `installGitViaWinget()` in the
  // same process: installers modify persistent user PATH but the current
  // Node process has a stale env.PATH.
  // spec-kit is installed via `uv tool install --from git+...` so git.exe
  // must be discoverable too.
  const knownDirs = [...knownUvInstallDirs(), ...knownGitInstallDirs()];
  env.PATH = `${knownDirs.join(sep)}${sep}${env.PATH ?? ""}`;

  // Then prepend uv's tool bin dir (where `uv tool install` places shims).
  const uvBinDir = getUvToolBinDir();
  if (uvBinDir) {
    env.PATH = `${uvBinDir}${sep}${env.PATH}`;
  }

  return env;
}

/**
 * Install uv using the official installer.
 * Windows: PowerShell `irm https://astral.sh/uv/install.ps1 | iex`
 * Unix: `curl -LsSf https://astral.sh/uv/install.sh | sh`
 *
 * Returns the full subprocess diagnostic (exit code, stdout, stderr) so the
 * caller can surface actionable detail when the install fails. Exit 0 alone
 * is not treated as success — the installer can claim success while leaving
 * uv unreachable from the current process; we verify via `isUvAvailable()`
 * (which augments PATH with the known install dirs).
 */
export function installUv(): { ok: boolean; stderr: string } {
  refuseInTests("uv");
  const isWin = platform() === "win32";

  const result = isWin
    ? spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "irm https://astral.sh/uv/install.ps1 | iex",
        ],
        { stdio: "pipe", timeout: 60_000, env: windowsPowerShellEnv() },
      )
    : spawnSync("sh", ["-c", "curl -LsSf https://astral.sh/uv/install.sh | sh"], {
        stdio: "pipe",
        timeout: 60_000,
        env: clonedEnvSinglePath(),
      });

  const stdout = result.stdout?.toString() ?? "";
  const stderr = result.stderr?.toString() ?? "";
  const combined = [
    `exit=${result.status} signal=${result.signal ?? "null"}`,
    stdout && `stdout:\n${stdout}`,
    stderr && `stderr:\n${stderr}`,
  ]
    .filter(Boolean)
    .join("\n");

  if (result.status !== 0) return { ok: false, stderr: combined };

  if (!isUvAvailable()) {
    return {
      ok: false,
      stderr: `${combined}\n\nInstaller exited 0 but \`uv --version\` is not callable from known dirs (~/.local/bin, ~/.cargo/bin). The persistent PATH update typically only takes effect in a new shell.`,
    };
  }

  return { ok: true, stderr: combined };
}

/**
 * Install spec-kit via uv tool install.
 */
export function installSpecKit(): { ok: boolean; stderr: string } {
  refuseInTests("spec-kit, with uv");
  const result = spawnSync("uv", specKitInstallArgs(), {
    stdio: "pipe",
    timeout: 120_000,
    env: envWithUvBin(),
  });

  const stdout = result.stdout?.toString() ?? "";
  const stderr = result.stderr?.toString() ?? "";
  const combined = [
    `exit=${result.status} signal=${result.signal ?? "null"}`,
    stdout && `stdout:\n${stdout}`,
    stderr && `stderr:\n${stderr}`,
  ]
    .filter(Boolean)
    .join("\n");
  if (result.status === 0) return { ok: true, stderr: combined };

  // No "already installed" swallow: `--force` means an existing tool is a reinstall,
  // not a conflict, so a non-zero exit here is a real failure. Swallowing it was what
  // let a developer's pre-existing unpinned specify-cli survive and leave the overlay
  // anchors facing an unknown upstream (spec 2026-07-24 5.4).

  return { ok: false, stderr: combined };
}

/**
 * Full argv for `specify init`, for the spawn call and for a message that names the command.
 *
 * Uses `--here` to init in the folder it runs in (the already-scaffolded project).
 * Project name and `--here` are mutually exclusive in spec-kit CLI,
 * so we omit the name — spec-kit infers it from the directory name.
 *
 * `--integration claude` is the current spec-kit flag (replaced `--ai claude`
 * as of v0.7.1). Installs commands as skills under `.claude/skills/speckit-*`
 * by default.
 *
 * `allowsLinks` is what the project says of itself (`allowsLinksIn` below).
 */
export function specifyInitArgs(integration: string, allowsLinks = false): string[] {
  return [
    "init",
    "--integration",
    integration,
    "--script",
    detectScriptType(),
    "--here",
    "--force",
    // Skips spec-kit's preflight check for the agent binary on PATH. The toolkit
    // already scaffolds each selected agent's surface — spec-kit only needs to
    // write its templates and memory. Whether the user has the agent installed
    // locally is orthogonal to whether spec-kit can run.
    "--ignore-agent-tools",
    ...(allowsLinks ? ["--allow-symlinks"] : []),
  ];
}

const allowingSchema = z.looseObject({ allow_symlinks: z.literal(true) });
/**
 * Whether the project lets spec-kit follow the links in it, which `specify init --allow-symlinks` saves. A run
 * without that option takes it back, whatever the project had.
 */
export function allowsLinksIn(projectDir: string): boolean {
  try {
    const path = join(projectDir, ".specify", "init-options.json");
    const text = readPlainFile(path, MOST_CONFIG_BYTES, "json").toString("utf8");
    return allowingSchema.safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

/** Run `specify init` in the project directory. */
export function runSpecifyInit(
  targetDir: string,
  integration: string,
  allowsLinks: boolean,
): { ok: boolean; stderr: string } {
  refuseInTests("specify init");
  const result = spawnSync("specify", specifyInitArgs(integration, allowsLinks), {
    cwd: targetDir,
    stdio: "pipe",
    // It lists every file in the agent's folder before it writes one, 20 s for 200,000 on a busy machine.
    timeout: 300_000,
    env: envWithUvBin(),
  });
  // specify-cli (Python/typer) often prints diagnostics to stdout, not stderr —
  // capture both so failures are actionable.
  const stdout = result.stdout?.toString() ?? "";
  const stderr = result.stderr?.toString() ?? "";
  const combined = [
    `exit=${result.status} signal=${result.signal ?? "null"}`,
    stdout && `stdout:\n${stdout}`,
    stderr && `stderr:\n${stderr}`,
  ]
    .filter(Boolean)
    .join("\n");
  return { ok: result.status === 0, stderr: combined };
}

/**
 * What to say where specify failed, from `said`, all that it wrote after a line about how it ended. Its words can
 * have names from the project in them. In a workflow project it ran in a copy that has only its own files.
 */
function initFailure(said: string, inProject: boolean): string {
  const lines = said.split(/\r?\n/);
  if (inProject && /\bsignal=SIG/.test(lines[0] ?? "")) {
    lines.push(
      "It took too long and was stopped. Many files in the agent's folder can be the cause, such as worktrees in .claude/worktrees.",
    );
  }
  // It says that of `integration.json` and does not name it. Its lines are as wide as the terminal.
  if (inProject && /Cannot\s+read\s+integration\s+state/.test(said)) {
    lines.push(
      "That is .specify/integration.json. Correct it, or delete it to have spec-kit make a new one.",
    );
  }
  return `specify init failed: ${asLines(lines)}`;
}

/** The programs that `ensureSpecKit` starts. The tests have others, and install nothing. */
export interface SpecKitTools {
  isUvAvailable: typeof isUvAvailable;
  installUv: typeof installUv;
  isGitAvailable: typeof isGitAvailable;
  installGit: typeof installGit;
  installSpecKit: typeof installSpecKit;
  isSpecifyAvailable: typeof isSpecifyAvailable;
  runSpecifyInit: typeof runSpecifyInit;
}

const TOOLS: SpecKitTools = {
  isUvAvailable,
  installUv,
  isGitAvailable,
  installGit,
  installSpecKit,
  isSpecifyAvailable,
  runSpecifyInit,
};

export interface EnsureSpecKitOptions {
  /** Project root — where `.specify/`, `.claude/`, `.agents/` live. */
  targetDir: string;
  /** spec-kit `--integration` value. Plain string, NOT AgentTargetId (deviation from spec
   *  §5.7, flagged at the top of this group): `PostInstallOptions.specKitIntegration` and
   *  `resolveSpecKitIntegration` both produce strings, and spec-kit owns the vocabulary. */
  integration: string;
  mode: "init" | "refresh" | "verify";
  dryRun?: boolean;
  /**
   * The agents of a project that `outputease workflow` set up (spec 016, D14). With them, an init or a
   * refresh is in workflow mode: such a project has no `.agents/` source, so nothing is written back
   * to one or regenerated from it, and the agents that spec-kit was not installed for get copies.
   */
  workflowAgents?: readonly WorkflowAgent[];
}

/** A generated file that the user has edited, and what is in it. */
interface Edit extends GeneratedFile {
  text: Buffer;
}

/** What is in the file now. Nothing where it is gone. */
function textAt(targetDir: string, { path }: GeneratedFile): Buffer {
  const abs = join(targetDir, path);
  return existsSync(abs) ? readFileSync(abs) : Buffer.alloc(0);
}

/**
 * The single spec-kit lifecycle entry point: ensure uv -> ensure git -> install
 * specify-cli at SPECKIT_REF -> `specify init --force` -> apply the archive-aware
 * numbering overlay -> re-bridge codex -> regenerate agent configs.
 *
 * Self-contained on purpose. `outputease speckit init` can be the FIRST toolkit command
 * a machine ever runs, so the bootstrap cannot be assumed to have happened in
 * `runPostInstall`. NOTE this self-bootstrap is what makes the STANDALONE CLI path work;
 * it is NOT a reason to relax `runPostInstall`'s own `options.uv` gate — see Task 13.
 *
 * `verify` probes and writes nothing. Degrade-don't-abort throughout: failures land on
 * `errors` for `renderSummary` / the CLI to print, matching the existing post-install
 * posture — `init` still succeeds and still writes the marker.
 *
 * An edit of the user's in a generated file stays (`keptEdits`), as in `outputease update`, which offers
 * this at its end. Only specify itself goes over one, in a skill of its own (`replacedEdits`). That list has
 * the changes in spec-kit's other files as well, and those at the source of such a skill in `.agents/`.
 */
export async function ensureSpecKit(
  opts: EnsureSpecKitOptions,
  tools: SpecKitTools = TOOLS,
): Promise<SpecKitResult> {
  const result: SpecKitResult = {
    mode: opts.mode,
    upstreamRef: SPECKIT_REF,
    uvReady: false,
    installed: false,
    initialized: false,
    overlay: [],
    bridgedSkills: [],
    refreshedSkills: [],
    regenerated: null,
    errors: [],
  };

  if (opts.dryRun) return result;

  if (opts.mode === "verify") {
    result.uvReady = tools.isUvAvailable();
    result.installed = tools.isSpecifyAvailable();
    result.initialized = isSpecKitThere(opts.targetDir);
    result.overlay = result.initialized
      ? verifyOverlay(opts.targetDir).results.map((r) => ({ file: r.file, outcome: r.status }))
      : [];
    collectOverlayErrors(result);
    return result;
  }

  // Before anything is installed. In a workflow project specify runs in a new folder of its own.
  const links = linksInTheWay(opts.targetDir, opts.integration);
  if (links.length > 0) {
    result.linksInTheWay = links;
    result.errors.push(
      printable(
        `spec-kit was not set up, because of a link in its way: ${links.join(", ")}. It would write through it, copy the file that it leads to, or stop halfway. ` +
          `Put the file or folder itself there, then run \`outputease speckit ${opts.mode}\`.`,
      ),
    );
    return result;
  }

  // Before specify, which writes some of these files itself. Then nobody can tell what was the user's.
  let edits: Edit[] = [];
  if (opts.workflowAgents === undefined) {
    try {
      const { replaced, errors } = editedGeneratedFiles(opts.targetDir);
      // The edits are not known then, and specify would go over them without a word. A first init goes on:
      // no file of spec-kit's is there yet, and what it cannot generate in the end is an error of its own.
      if (errors.length > 0 && isSpecKitThere(opts.targetDir)) {
        const why = `spec-kit was left as it is, because the agents' files cannot be generated: ${errors.join("; ")}.`;
        result.errors.push(
          printable(`${why} Correct that, then run \`outputease speckit ${opts.mode}\` again.`),
        );
        return result;
      }
      if (errors.length > 0) {
        // It throws where that error is a manifest with too long a list or no JSON, which stops a first init as well.
        readGeneratedRecord(join(opts.targetDir, ".agents"));
        // So does one that is too large, while the folder that made it so is still there.
        const { size } = statSync(join(opts.targetDir, MANIFEST_PATH));
        if (size > MOST_BYTES) throw new Error(errors.join("; "));
      }
      edits = replaced.map((file) => ({ ...file, text: textAt(opts.targetDir, file) }));
    } catch (err) {
      // Its manifest cannot be read, or not be written again, so nothing could be generated in the end.
      result.errors.push(printable(err instanceof Error ? err.message : String(err)));
      return result;
    }
  }

  if (!tools.isUvAvailable()) {
    const uv = tools.installUv();
    if (!uv.ok) {
      result.errors.push(`uv install failed: ${uv.stderr}`);
      return result;
    }
  }
  result.uvReady = true;

  // spec-kit ships from a git+ URL; uv needs a git binary to clone it.
  if (!tools.isGitAvailable() && !(await tools.installGit())) {
    result.errors.push(
      "Git is required to install spec-kit. Install Git manually " +
        "(https://git-scm.com/download/win or `winget install Git.Git`), " +
        "then re-run `outputease speckit init` to finish spec-kit setup.",
    );
    return result;
  }

  const install = tools.installSpecKit();
  if (!install.ok) {
    result.errors.push(`spec-kit install failed (${specKitInstallSpec()}): ${install.stderr}`);
    return result;
  }
  result.installed = true;

  // A workflow project has its own way: there specify runs in a copy, and nothing is written back.
  const lostChanges =
    opts.workflowAgents === undefined
      ? watchSpecKitFiles(opts.targetDir, opts.integration)
      : () => [];
  const isGone = watchGeneratedFiles(opts.targetDir, opts.integration);
  const noLongerMade = watchCommands(opts.targetDir, opts.integration);
  let undoEvents: () => void;
  try {
    undoEvents = turnEventsOff(opts.targetDir);
  } catch (err) {
    // Without that file, specify could write hooks into the user's settings.
    const why = err instanceof Error ? err.message : String(err);
    result.errors.push(
      printable(`spec-kit was not set up, because ${EVENTS_FILE} could not be written: ${why}`),
    );
    return result;
  }
  let undoAgent: () => void;
  try {
    undoAgent = setActiveAgent(opts.targetDir, opts.integration);
  } catch (err) {
    undoEvents();
    const why = err instanceof Error ? err.message : String(err);
    result.errors.push(printable(`spec-kit was not set up, because of its settings: ${why}`));
    return result;
  }
  const init = tools.runSpecifyInit(
    opts.targetDir,
    opts.integration,
    allowsLinksIn(opts.targetDir),
  );
  // Also when it failed halfway. The name alone does not tell: `speckit-archive` is not one of its skills.
  const canBeIts = ({ path }: GeneratedFile) => canBeSpecKits(path, opts.integration);
  const replaced = edits.filter(
    (edit) =>
      canBeIts(edit) &&
      isGone(edit.path, edit.text.toString(), textAt(opts.targetDir, edit).toString()),
  );
  if (opts.workflowAgents === undefined) {
    result.keptEdits = [];
    result.replacedEdits = replaced.map(({ path }) => path);
  }
  if (!init.ok) {
    undoAgent();
    undoEvents();
    result.replacedEdits?.push(...lostChanges());
    result.errors.push(initFailure(init.stderr, opts.workflowAgents === undefined));
    return result;
  }
  result.initialized = true;

  const { workflowAgents } = opts;
  const rules = workflowAgents && WORKFLOW_OVERLAY_RULES;
  result.overlay = applyOverlayToDir(opts.targetDir, rules).results.map((r) => ({
    file: r.file,
    outcome: r.status,
  }));
  collectOverlayErrors(result);

  if (workflowAgents !== undefined) {
    // After the overlay, so that the copies have its changes.
    const primary = workflowAgentSchema.parse(opts.integration);
    result.paths = bridgeSpecKit(opts.targetDir, primary, workflowAgents);
    return result;
  }

  // Claude write-back (finding C1). MUST run here: after `specify init` has written the
  // fresh bodies into `.claude/skills/`, before the codex bridge reads that tree for
  // ownership, and before `maybeRegenerate` re-emits `.claude/` from the neutral source.
  // It is the only step that makes a refresh survive regeneration at all. A project for Claude Code
  // alone has no such source: nothing is generated there, and `agents migrate` refuses where it finds one.
  if (hasNeutralSource(opts.targetDir)) {
    const writeBack = writeBackSpecKitSkills(opts.targetDir);
    result.errors.push(...writeBack.errors);
    result.refreshedSkills = [...writeBack.advanced];
  }

  // Codex re-bridge. Gated on claude being the primary integration: when codex IS the
  // primary, upstream's own `--integration codex` output is authoritative. A claude-only
  // scaffold has no `.agents/targets/codex`, so this no-ops.
  const codexSource = join(opts.targetDir, ".agents", "targets", "codex");
  const bridgeRan = opts.integration === "claude" && existsSync(codexSource);
  if (bridgeRan) {
    const bridge = bridgeSpecKitSkillsToCodex(opts.targetDir);
    result.bridgedSkills = bridge.bridged;
    result.errors.push(...bridge.errors);
  }

  // Regeneration. Previously this sat inside the codex branch, which was sound only while
  // the bridge was the sole writer of neutral source in this path. The write-back above is
  // a second one, and it runs in projects that have no `.agents/targets/codex` too —
  // leaving regeneration codex-gated would end a refresh with an advanced source,
  // an unrefreshed manifest, and `agents:check` reporting drift the operator did not cause.
  // The codex arm stays unconditional within its branch so existing behaviour is unchanged.
  if (bridgeRan || result.refreshedSkills.length > 0) {
    // Looked up again, because the download takes minutes, in which the user can edit one more. With all
    // of them in `keep`, no edit is replaced.
    const keep = new Set(editedGeneratedFiles(opts.targetDir).replaced.map((file) => file.path));
    const regen = maybeRegenerate(opts.targetDir, { multiAgent: true, dryRun: false, keep });
    if (regen.reason && regen.reason !== "no-manifest") {
      result.errors.push(`Agent config regeneration failed: ${regen.reason}`);
    }
    result.regenerated = regen.regenerated;
    if (regen.linked) result.linked = regen.linked;
    // A new skill of spec-kit's that could not be copied to `.agents/` was kept too, but it is no edit.
    const users = new Set(edits.filter((edit) => !replaced.includes(edit)).map(({ path }) => path));
    result.keptEdits = (regen.kept ?? []).filter((file) => users.has(file.path) || !canBeIts(file));
    if (regen.notOurs) result.notOurs = regen.notOurs;
  }
  // Last, when the copies in `.agents/` are written too.
  result.replacedEdits?.push(...lostChanges());
  const left = leftBehind(opts.targetDir, opts.integration);
  if (left.length > 0) result.leftBehind = left;
  const older = noLongerMade();
  if (older.length > 0) result.noLongerMade = older;
  const twice = codexTwice(opts.targetDir, opts.integration);
  if (twice.length > 0) result.codexTwice = twice;

  return result;
}

export interface SpecKitWriteBackResult {
  /** Skills whose neutral source was created or advanced to the freshly-installed body. */
  advanced: string[];
  /** Skills whose neutral source already matched — a real no-op, not a skip. */
  unchanged: string[];
  /** Skills deliberately not written back because OutputEase authored them. */
  skipped: string[];
  /** Per-skill failures. Never thrown — a refresh degrades, it does not abort. */
  errors: string[];
}

/**
 * Carry freshly-installed spec-kit skill bodies back into the neutral source (finding C1).
 *
 * `specify init` writes upstream skills to `.claude/skills/speckit-*`, which is a
 * GENERATED tree — `.agents/generated.manifest.json` lists every one of them. Without this
 * step `maybeRegenerate` immediately re-emits `.claude/` from the untouched
 * `.agents/targets/claude/skills/`, silently reverting the upgrade it just performed.
 * `agents:check` cannot see it: output still matches source, because both went stale
 * together. That is why the bug survived — the drift detector agreed with the drift.
 *
 * **Authorship is derived, never a name list**, and from the same single fact
 * `codex-bridge.ts` uses: where a skill's source lives. `.agents/skills/<name>/` means
 * OutputEase authored it, so its `.claude/` body is OE output rather than upstream input
 * and writing it into the upstream target tree would both duplicate the source and
 * mis-classify the skill for the codex bridge downstream. Everything else matching
 * `speckit-*` came from upstream. The two sets are disjoint at the monorepo root:
 * `speckit-archive` alone in `.agents/skills/`, the others in the target tree. A project
 * that was for Codex alone has spec-kit's own skills in `.agents/skills/` too, and
 * `skillsInPlace` tells those apart.
 *
 * A skill upstream added since the last refresh is CREATED rather than skipped — the
 * alternative is a silent omission, which is the failure class this whole function exists
 * to remove (Constitution: a guard that cannot run MUST fail, not skip).
 *
 * Ordering matters and is asserted by the caller below: this runs after
 * `applyOverlayToDir`, before `bridgeSpecKitSkillsToCodex` (whose ownership probe reads
 * the tree this populates) and before `maybeRegenerate`.
 */
export function writeBackSpecKitSkills(projectDir: string): SpecKitWriteBackResult {
  const result: SpecKitWriteBackResult = {
    advanced: [],
    unchanged: [],
    skipped: [],
    errors: [],
  };
  const generated = join(projectDir, ".claude", "skills");
  if (!existsSync(generated)) return result;
  const realRoot = realpathSync(projectDir);
  const inPlace = skillsInPlace(projectDir);

  for (const name of readdirSync(generated).sort()) {
    if (!name.startsWith("speckit-")) continue;
    const src = join(generated, name, "SKILL.md");
    if (!existsSync(src)) continue;
    // OE-authored: its source is `.agents/skills/<name>/`, not the upstream target tree.
    if (existsSync(join(projectDir, ".agents", "skills", name)) && !inPlace.has(name)) {
      result.skipped.push(name);
      continue;
    }
    const dest = join(projectDir, ".agents", "targets", "claude", "skills", name, "SKILL.md");
    try {
      const fresh = readSpecKitSkill(generated, name);
      // With the line ends of Windows it is not what is generated from the source, and would be left alone
      // from then on as a file of the project's own. An edit in the source would never reach it.
      if (readFileSync(src, "utf-8") !== fresh) {
        if (escapesTarget(src, realRoot)) throw new Error(BEHIND_LINK);
        writeFileSync(src, fresh);
      }
      if (existsSync(dest) && readFileSync(dest, "utf-8") === fresh) {
        result.unchanged.push(name);
        continue;
      }
      if (escapesTarget(dest, realRoot)) throw new Error(BEHIND_LINK);
      mkdirSync(join(dest, ".."), { recursive: true });
      writeFileSync(dest, fresh);
      result.advanced.push(name);
    } catch (err) {
      result.errors.push(
        `speckit write-back: ${name}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

/**
 * Turn the two fail-loud overlay outcomes into operator-readable errors. `skipped`
 * (required:false + file absent) is informational and stays silent, except when both
 * core numbering scripts are skipped: then no numbering patch applied at all.
 */
function collectOverlayErrors(result: SpecKitResult): void {
  for (const report of result.overlay) {
    if (report.outcome === "anchorMissing") {
      result.errors.push(
        `archive-aware numbering NOT applied: anchor not found in ${report.file} ` +
          `(expected spec-kit ${SPECKIT_REF}). Feature numbering will reuse archived ` +
          "numbers once archive/specs/ exists. Re-run: outputease speckit verify",
      );
    } else if (report.outcome === "verifyFailed") {
      result.errors.push(
        `archive-aware numbering applied but did not verify in ${report.file} ` +
          `(expected spec-kit ${SPECKIT_REF}). Re-run: outputease speckit verify`,
      );
    }
  }
  const coverage = numberingCoverageError(
    result.overlay.map((report) => ({ file: report.file, status: report.outcome })),
  );
  if (coverage !== null) result.errors.push(coverage);
}
