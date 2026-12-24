import { homedir, platform } from "node:os";
import { join } from "node:path";

/**
 * Cross-platform system-path helpers. Windows installs are not guaranteed to
 * live on the C: drive (`%SystemRoot%` / `%ProgramFiles%` can point elsewhere on
 * enterprise/custom/cloud images), so these derive paths from the environment
 * with the conventional C: locations as a last-resort fallback.
 */

/** Absolute path to the OS-shipped tar binary (bsdtar on Win/macOS, GNU on Linux). */
export function systemTarBin(): string {
  if (process.platform === "win32") {
    return join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  }
  return "tar";
}

/** Candidate "Program Files" roots on Windows, env-derived with C: fallbacks. */
export function programFilesDirs(): string[] {
  const dirs = [
    process.env.ProgramFiles ?? "C:\\Program Files",
    process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)",
  ];
  return [...new Set(dirs)];
}

/**
 * Clone an env object with the PATH variable normalized to a single `PATH`
 * key. Windows env vars are case-insensitive at the OS level, but Node exposes
 * `process.env` with whatever case Windows used (`Path` is the canonical
 * Windows form). Shallow-cloning then assigning `env.PATH` leaves BOTH `Path`
 * (old) and `PATH` (new) on the clone, and the OS-original `Path` wins in the
 * child — so prepended dirs are silently ignored. Strip all case variants,
 * then re-set a single `PATH`.
 */
export function clonedEnvSinglePath(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...source };
  const existingPath = source.PATH ?? source.Path ?? source.path ?? "";
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "PATH") {
      delete env[key];
    }
  }
  env.PATH = existingPath;
  return env;
}

/**
 * The environment with the PATH that the user has, for a look at what is installed. `bin/_launcher.cjs`
 * puts the folder of the Bun that it runs in front of PATH, and another Node.js can stand there, which the
 * project's hooks never meet. It hands the user's own PATH on in OE_USER_PATH. Without that, the CLI was not
 * started by the launcher, and PATH is the user's.
 */
export function userEnv(): NodeJS.ProcessEnv {
  const env = clonedEnvSinglePath();
  return { ...env, PATH: process.env.OE_USER_PATH ?? env.PATH };
}

/** The folder in the user's home that the PortableGit fallback is unpacked into. */
export const PORTABLE_GIT_DIRNAME = ".outputease-portable-git";

/**
 * Known directories where Git for Windows places git.exe.
 * spec-kit install pulls from `git+https://...` which requires a git binary;
 * fresh Windows machines have none, so the toolkit may auto-install Git via
 * winget and then needs git.exe on PATH in the current process.
 */
export function knownGitInstallDirs(): string[] {
  if (platform() !== "win32") return [];
  const home = homedir();
  return [
    ...programFilesDirs().map((dir) => join(dir, "Git", "cmd")),
    join(home, "AppData", "Local", "Programs", "Git", "cmd"),
    // PortableGit fallback dropped by installPortableGitOnWindows()
    join(home, PORTABLE_GIT_DIRNAME, "cmd"),
  ];
}

/**
 * Build a PATH-augmented env containing known Git install dirs.
 * Used to detect Git after a fresh winget install (the user-PATH update
 * the installer makes only takes effect in new shells).
 */
export function envWithKnownGitDirs(): NodeJS.ProcessEnv {
  const env = clonedEnvSinglePath();
  const dirs = knownGitInstallDirs();
  if (dirs.length === 0) return env;
  const sep = platform() === "win32" ? ";" : ":";
  env.PATH = `${dirs.join(sep)}${sep}${env.PATH ?? ""}`;
  return env;
}
