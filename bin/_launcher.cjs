#!/usr/bin/env node
/**
 * Node-runnable launcher for the toolkit's bin entries.
 *
 * The toolkit ships TypeScript source and runs under Bun (no build step).
 * npm generates bin shims from the entry file's shebang, so a TS entry with a
 * Bun shebang produces a shim that invokes `bun.exe` — dead on arrival for
 * `npm install -g` users who don't have Bun. This launcher runs under any
 * Node (npm's shims always use node), locates Bun and delegates to the real
 * TS entry.
 *
 * When Bun is absent it bootstraps it via the official installer: in a
 * terminal it asks first, with no terminal attached (CI, scripts) it installs
 * without asking, and OE_NO_BUN_BOOTSTRAP=1 refuses outright. Bun below
 * MIN_BUN_VERSION exits with an upgrade hint, because the entry runs with
 * `--no-env-file` (first shipped in Bun 1.3.3) so a project's .env files never
 * load into the CLI's own process. For the same reason Bun's config is pinned
 * to the bunfig.toml shipped next to this file, so a project's bunfig.toml
 * (a `preload`, say) never runs inside the CLI.
 *
 * Runs under plain CommonJS Node with zero dependencies: it executes before
 * any package code and must not assume Bun, TS, or node_modules.
 */
"use strict";

const { spawnSync } = require("node:child_process");
const { accessSync, constants, readSync, statSync } = require("node:fs");
const { homedir } = require("node:os");
const path = require("node:path");
const { isatty } = require("node:tty");

const IS_WIN = process.platform === "win32";
const BUN_EXE = IS_WIN ? "bun.exe" : "bun";

/** The first Bun release with `--no-env-file`. */
const MIN_BUN_VERSION = "1.3.3";

/** The package's own (settings-free) Bun config; replaces the cwd bunfig.toml. */
const SHIPPED_BUNFIG = path.join(__dirname, "bunfig.toml");

/** Directories where bun's official installer places the binary. */
function knownBunDirs(env) {
  const dirs = [];
  if (env.BUN_INSTALL) dirs.push(path.join(env.BUN_INSTALL, "bin"));
  const home = env.HOME || env.USERPROFILE || homedir();
  if (home) dirs.push(path.join(home, ".bun", "bin"));
  return dirs;
}

/**
 * Clone env normalized to a single PATH key. Windows env vars are
 * case-insensitive at the OS level; a clone holding both `Path` and `PATH`
 * lets the OS-original `Path` win in the child, silently dropping any
 * prepended directories. Every spawn's env comes from here, so on Windows it
 * also sets NoDefaultCurrentDirectoryInExePath: a child that runs a bare
 * command name then skips the working directory (defence in depth; the
 * launcher itself never runs Bun by its bare name).
 */
function cloneEnvWithSinglePath(baseEnv) {
  const env = { ...baseEnv };
  const existingPath = baseEnv.PATH || baseEnv.Path || baseEnv.path || "";
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") delete env[key];
  }
  env.PATH = existingPath;
  if (IS_WIN) env.NoDefaultCurrentDirectoryInExePath = "1";
  return env;
}

/**
 * The folders on the PATH that a program may be taken from: the absolute ones,
 * without the working directory (compared case-insensitively on Windows). An
 * empty or a relative entry means that one or a folder in it, and a repository
 * could ship a program there.
 */
function programDirs(baseEnv, cwd) {
  const key = (p) => (IS_WIN ? path.resolve(p).toLowerCase() : path.resolve(p));
  const here = key(cwd);
  return cloneEnvWithSinglePath(baseEnv)
    .PATH.split(IS_WIN ? ";" : ":")
    .map((entry) => (IS_WIN ? entry.replace(/^"(.*)"$/, "$1") : entry))
    .filter((dir) => dir !== "" && path.isAbsolute(dir) && key(dir) !== here);
}

/**
 * Env for delegating to bun: a normalized PATH with the directory of the Bun
 * being run first, so the CLI's own `bun` calls reach that same Bun (a fresh
 * install is not on the stale PATH, and a known dir may hold an older Bun the
 * launcher passed over). Without a Bun given, the known bun dirs go first.
 *
 * That directory can hold another Node.js than the one the user has, as
 * Homebrew's does. So OE_USER_PATH hands on the folders that were on the PATH,
 * for the CLI to see what is installed (`userEnv` in src/platform.ts). It is
 * written anew at every start, since an `outputease` that this one starts
 * inherits it.
 */
function delegateEnv(baseEnv, bun) {
  const env = cloneEnvWithSinglePath(baseEnv);
  const sep = IS_WIN ? ";" : ":";
  const dirs = bun ? [path.dirname(bun)] : knownBunDirs(env);
  env.OE_USER_PATH = programDirs(baseEnv, process.cwd()).join(sep);
  env.PATH = `${dirs.join(sep)}${sep}${env.PATH}`;
  return env;
}

/**
 * Env for running bun's Windows installer through `powershell` (5.1).
 * A PowerShell 7 parent (GitHub Actions pwsh steps, modern terminals) exports
 * a PSModulePath pointing at PS7 module directories; the spawned 5.1 inherits
 * it and can't autoload its own core modules, killing the installer. Strip it
 * so 5.1 rebuilds its default module path.
 */
function bunInstallEnv(baseEnv) {
  const env = cloneEnvWithSinglePath(baseEnv);
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PSMODULEPATH") delete env[key];
  }
  return env;
}

/** Whether `p` names an existing regular file. */
function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether `p` is a file this process can run, for the PATH probe: on POSIX it
 * must also carry the execute bit, so a non-executable `bun` early in PATH is
 * skipped as execvp would skip it. Windows has no execute bit, so a file is
 * enough there. A known install dir keeps plain `isFile`: a broken Bun there
 * is reported by the floor error, naming it, rather than reinstalled.
 */
function isExecutableFile(p) {
  if (!isFile(p)) return false;
  if (IS_WIN) return true;
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The first `bun` (`bun.exe` on Windows) in an absolute PATH entry, as an
 * absolute path, or null. Bun is never run by its bare name: Windows looks in
 * the working directory before PATH, so a repository that ships its own
 * bun.exe would run in its place. For the same reason, programDirs leaves out
 * empty, relative and working-directory entries.
 */
function bunOnPath(baseEnv, exists = isExecutableFile, cwd = process.cwd()) {
  for (const dir of programDirs(baseEnv, cwd)) {
    const candidate = path.join(dir, BUN_EXE);
    if (exists(candidate)) return candidate;
  }
  return null;
}

/**
 * Locate bun as `{ path, version }`, `path` always absolute: the known
 * install dirs first (fresh installs aren't on the current process's stale
 * PATH), then the first Bun in an absolute PATH entry (bunOnPath). The first
 * Bun at MIN_BUN_VERSION or later wins, so an old Bun in a known dir does not
 * hide a current one on PATH. When none meets the floor, the first Bun found
 * is returned (version null when unreadable) for the floor error; with no Bun
 * at all, null. `version`, `exists` and `cwd` are injectable for tests.
 */
function locateBun(baseEnv, options = {}) {
  const version = options.version ?? ((bin) => bunVersion(bin, baseEnv));
  // An injected `exists` stands in for both probes; otherwise each keeps its own default.
  const exists = options.exists ?? isFile;
  const cwd = options.cwd ?? process.cwd();
  let first = null;
  const consider = (bin) => {
    const found = { path: bin, version: version(bin) };
    if (bunMeetsMinimum(found.version)) return found;
    if (first === null) first = found;
    return null;
  };
  try {
    for (const dir of knownBunDirs(baseEnv)) {
      const bin = path.join(dir, BUN_EXE);
      if (!path.isAbsolute(bin) || !exists(bin)) continue;
      const found = consider(bin);
      if (found) return found;
    }
    const onPath = bunOnPath(baseEnv, options.exists, cwd);
    if (onPath) {
      const found = consider(onPath);
      if (found) return found;
    }
  } catch {
    // fall through with what was found
  }
  return first;
}

/** Locate bun (see locateBun). Returns its absolute path or null. */
function findBun(baseEnv) {
  const found = locateBun(baseEnv);
  return found ? found.path : null;
}

/**
 * The refusal for a Bun below MIN_BUN_VERSION. It names the binary, because
 * a bare `bun upgrade` acts on the Bun on PATH, which may be another one.
 */
function floorMessage(found) {
  const version = found.version ?? "an unreadable version";
  const bin = /\s/.test(found.path) ? `"${found.path}"` : found.path;
  return (
    `outputease needs Bun ${MIN_BUN_VERSION} or later and found ${version} at ${found.path}. ` +
    `Run \`${bin} upgrade\`, then re-run this command.\n`
  );
}

/**
 * The installed bun's version string (`bun --version`), or null when it
 * can't be read.
 */
function bunVersion(bun, env) {
  try {
    const result = spawnSync(bun, ["--version"], {
      encoding: "utf8",
      timeout: 10_000,
      env: cloneEnvWithSinglePath(env),
    });
    if (result.status !== 0 || typeof result.stdout !== "string") return null;
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

/** Parse the leading `major.minor.patch` of a version string, or null. */
function parseVersion(v) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(typeof v === "string" ? v : "");
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** True when `v` is MIN_BUN_VERSION or later. Unparseable input is false. */
function bunMeetsMinimum(v) {
  const found = parseVersion(v);
  const min = parseVersion(MIN_BUN_VERSION);
  if (!found || !min) return false;
  for (let i = 0; i < 3; i++) {
    if (found[i] !== min[i]) return found[i] > min[i];
  }
  return true;
}

/**
 * Bun args for running the entry. `--no-env-file` keeps project .env files
 * out, and `--config=` swaps the cwd bunfig.toml for the shipped one. Only the
 * `=` form works: `-c <path>` is not read as the config path.
 */
function bunArgs(entry, argv, config = SHIPPED_BUNFIG) {
  return ["--no-env-file", `--config=${config}`, entry, ...argv];
}

/**
 * What to do when bun is missing: "refuse" when OE_NO_BUN_BOOTSTRAP=1,
 * "ask" in a terminal, "install" when no terminal is attached.
 */
function bootstrapMode(env, interactive) {
  if (env.OE_NO_BUN_BOOTSTRAP === "1") return "refuse";
  return interactive ? "ask" : "install";
}

/** True for an empty answer (Enter), "y" or "yes", in any case and padding. */
function isAffirmative(a) {
  const answer = String(a).trim().toLowerCase();
  return answer === "" || answer === "y" || answer === "yes";
}

/** Read the answer from stdin (fd 0) into `buf`; returns the byte count. */
function readStdin(buf) {
  return readSync(0, buf, 0, 256, null);
}

/**
 * Write the question and read one answer (stderr and stdin unless injected).
 * An Enter press reads "\n" and counts as yes. EOF (0 bytes: Ctrl-D or a
 * closed stdin) and any read error count as "no".
 */
function askYesNo(question, read = readStdin, write = (s) => process.stderr.write(s)) {
  write(question);
  try {
    const buf = Buffer.alloc(256);
    const n = read(buf);
    if (n === 0) return false;
    return isAffirmative(buf.toString("utf8", 0, n));
  } catch {
    return false;
  }
}

/** Install bun via the official installer. Returns locateBun's result or null. */
function installBun(baseEnv) {
  // Set by the toolkit's own tests (src/installer-guard.ts), which may not change the machine.
  if (baseEnv.OE_TEST_NO_INSTALLER === "1") {
    throw new Error("a test reached a real installer: Bun. Give it a stand-in.");
  }
  const result = IS_WIN
    ? spawnSync(
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-Command",
          "irm https://bun.sh/install.ps1 | iex",
        ],
        { stdio: ["ignore", "inherit", "inherit"], timeout: 180_000, env: bunInstallEnv(baseEnv) },
      )
    : spawnSync("bash", ["-c", "curl -fsSL https://bun.sh/install | bash"], {
        stdio: ["ignore", "inherit", "inherit"],
        timeout: 180_000,
        env: cloneEnvWithSinglePath(baseEnv),
      });
  if (result.status !== 0) return null;
  return locateBun(baseEnv);
}

/** Run the given TS entry (relative to the package root) under bun. */
function main(entryRel) {
  const entry = path.join(__dirname, "..", entryRel);
  let bun = locateBun(process.env);

  if (!bun) {
    // stdin.isTTY through isatty(0): reading `process.stdin` creates a tty
    // stream that flips fd 0 to non-blocking, and askYesNo's readSync(0)
    // would then fail with EAGAIN before the user can answer.
    const interactive = isatty(0) && Boolean(process.stderr.isTTY);
    const mode = bootstrapMode(process.env, interactive);
    if (mode === "refuse") {
      process.stderr.write(
        "outputease requires the Bun runtime and OE_NO_BUN_BOOTSTRAP=1 is set.\n" +
          "Install Bun manually: https://bun.sh (then re-run this command).\n",
      );
      process.exit(1);
    }
    if (mode === "ask") {
      const yes = askYesNo(
        "Bun runtime not found. outputease runs on Bun. Install it now from https://bun.sh? [Y/n] ",
      );
      if (!yes) {
        process.stderr.write(
          `Install Bun ${MIN_BUN_VERSION} or later from https://bun.sh, then re-run this command.\n`,
        );
        process.exit(1);
      }
    } else {
      process.stderr.write(
        "Bun runtime not found. Installing it now from https://bun.sh (one time)...\n",
      );
    }
    bun = installBun(process.env);
  }

  if (!bun) {
    process.stderr.write(
      "outputease requires the Bun runtime, and installing it automatically failed.\n" +
        (IS_WIN
          ? 'Install it manually, then re-run:\n  powershell -c "irm bun.sh/install.ps1 | iex"\n'
          : "Install it manually, then re-run:\n  curl -fsSL https://bun.sh/install | bash\n"),
    );
    process.exit(1);
  }

  if (!bunMeetsMinimum(bun.version)) {
    process.stderr.write(floorMessage(bun));
    process.exit(1);
  }

  const result = spawnSync(bun.path, bunArgs(entry, process.argv.slice(2)), {
    stdio: "inherit",
    env: delegateEnv(process.env, bun.path),
  });
  if (result.error) {
    process.stderr.write(`Failed to launch bun: ${result.error.message}\n`);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

module.exports = {
  MIN_BUN_VERSION,
  askYesNo,
  bootstrapMode,
  bunArgs,
  bunInstallEnv,
  bunMeetsMinimum,
  bunOnPath,
  delegateEnv,
  findBun,
  floorMessage,
  isAffirmative,
  knownBunDirs,
  locateBun,
  main,
};
