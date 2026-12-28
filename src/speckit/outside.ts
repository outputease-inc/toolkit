import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import { stripVTControlCharacters } from "node:util";
import { envWithUvBin, isGitAvailable, isUvAvailable } from "./install";
import { SPECKIT_VERSION } from "./pin";

/** What an install of spec-kit would find and change on this machine, outside the project. */
export interface OutsideLook {
  /** Whether uv is here. Where it is not, it is installed first. */
  readonly uv: boolean;
  /** The version of the `specify` command that is here, or null where there is none. */
  readonly specify: string | null;
  /** Whether Git is installed too, which `ensureSpecKit` does on Windows where there is none. */
  readonly installsGit: boolean;
}

/** What `lookOutside` asks this machine. The tests have others. */
export interface OutsideTools {
  isUvAvailable: typeof isUvAvailable;
  isGitAvailable: typeof isGitAvailable;
  specifyVersion: typeof specifyVersion;
  platform: typeof platform;
}

/** The version that `specify` gives itself, found where `ensureSpecKit` finds it. */
function specifyVersion(): string | null {
  const { error, stdout } = spawnSync("specify", ["--version"], {
    ...{ stdio: "pipe", encoding: "utf8", timeout: 10_000 },
    env: envWithUvBin(),
  });
  if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return null;
  // It colors the number where FORCE_COLOR is set. One that gives no number is replaced like any other.
  const said = stripVTControlCharacters(stdout ?? "");
  return /^specify (\d[\w.+-]*)/m.exec(said)?.[1] ?? "(version unknown)";
}

/** Looks, and changes nothing. It starts Python, which takes about a second. */
export function lookOutside(
  tools: OutsideTools = { isUvAvailable, isGitAvailable, specifyVersion, platform },
): OutsideLook {
  return {
    uv: tools.isUvAvailable(),
    specify: tools.specifyVersion(),
    installsGit: tools.platform() === "win32" && !tools.isGitAvailable(),
  };
}

/** What an install of spec-kit does outside the project, for the user to know before it starts. */
export function outsideNotice({ uv, specify, installsGit }: OutsideLook): string {
  const found =
    specify === SPECKIT_VERSION
      ? "That version is here already, and is installed again."
      : `It replaces specify ${specify}, which is here now.`;
  return [
    `spec-kit ${SPECKIT_VERSION} is downloaded from GitHub, and uv puts its specify command on this machine.`,
    ...(specify === null ? [] : [found]),
    ...(uv ? [] : ["uv is not here yet and is installed first, from https://astral.sh."]),
    ...(installsGit ? ["Git for Windows is installed too."] : []),
  ].join(" ");
}
