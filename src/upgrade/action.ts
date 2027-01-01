import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { confirm, intro, isCancel, log, outro } from "@clack/prompts";
import pkg from "../../package.json" with { type: "json" };
import { refuseInTests } from "../installer-guard";
import { clonedEnvSinglePath } from "../platform";
import { FetchError, fetchLatestVersion } from "../update/fetch";
import { compareSemver } from "../version/compare";
import { printable } from "../workflow/printable";
import { ADD_GLOBAL, projectCommands } from "./commands";
import { detectInstall, type Install } from "./detect";

const PACKAGE_SPEC = "@outputease/toolkit@latest";

export type UpgradeOptions = { yes: boolean; dryRun: boolean };

export type UpgradeDeps = {
  fetchLatestVersion?: typeof fetchLatestVersion;
  runInstall?: (cmd: string, args: string[]) => { status: number | null };
  runningPath?: string;
  cwd?: string;
  isTTY?: boolean;
};

function defaultRunInstall(cmd: string, args: string[]): { status: number | null } {
  refuseInTests([cmd, ...args].join(" "));
  const r = spawnSync(cmd, args, { stdio: "inherit", env: clonedEnvSinglePath() });
  return { status: r.status };
}

/** Names the command for an install that this one does not touch. It runs nothing, a dry run or not. */
function printAdvice(install: Exclude<Install, { kind: "bun" }>, cwd: string): void {
  const print = (commands: string[]) => log.message(commands.map((c) => `  ${c}`).join("\n"));
  switch (install.kind) {
    case "project": {
      const { add, run } = projectCommands(install.dir, PACKAGE_SPEC);
      log.info("This is the copy in this project (package.json). This command updates it:");
      print([add]);
      // Elsewhere in the project it would add a second copy.
      const where = install.dir === cwd ? "" : ` in ${printable(install.dir)}`;
      // Alone, `outputease` is the copy installed for the whole machine, or nothing.
      outro(`Run it${where}, then check with \`${run} outputease --version\`.`);
      return;
    }
    case "bunx":
    case "npx":
      log.info(
        `${install.kind} ran the toolkit without installing it, so there is nothing to upgrade. This command takes the newest version:`,
      );
      print([`${install.kind} ${PACKAGE_SPEC} <command>`]);
      outro("Nothing to install.");
      return;
    case "unknown":
      log.warn("Could not determine how outputease was installed. Update it with one of:");
      print(Object.values(ADD_GLOBAL).map((add) => `${add} ${PACKAGE_SPEC}`));
      outro("Run the command matching your install, then check with `outputease --version`.");
      return;
    default:
      log.info(`This copy was installed with ${install.kind}. This command updates it:`);
      print([`${ADD_GLOBAL[install.kind]} ${PACKAGE_SPEC}`]);
      outro("Run it, then check with `outputease --version`.");
  }
}

export async function upgradeAction(
  options: UpgradeOptions = { yes: false, dryRun: false },
  deps: UpgradeDeps = {},
): Promise<{ exitCode: number }> {
  const fetchVer = deps.fetchLatestVersion ?? fetchLatestVersion;
  const runInstall = deps.runInstall ?? defaultRunInstall;
  const runningPath = deps.runningPath ?? fileURLToPath(import.meta.url);
  const cwd = deps.cwd ?? process.cwd();
  const isTTY = deps.isTTY ?? Boolean(process.stdin.isTTY);

  intro(`outputease upgrade v${pkg.version}`);

  let latest: string;
  try {
    latest = (await fetchVer()).version;
  } catch (err) {
    if (err instanceof FetchError) {
      log.error(
        err.kind === "network"
          ? "Network required. outputease upgrade cannot run offline."
          : err.message,
      );
      return { exitCode: 3 };
    }
    throw err;
  }

  if (compareSemver(pkg.version, latest) >= 0) {
    log.info(`outputease ${pkg.version} is already the latest published version.`);
    outro("Nothing to do.");
    return { exitCode: 0 };
  }

  log.info(`Update available: ${pkg.version} → ${latest}`);

  const install = detectInstall(runningPath, { cwd });
  if (install.kind !== "bun") {
    printAdvice(install, cwd);
    return { exitCode: 0 };
  }

  const cmd = "bun";
  const args = ["add", "-g", PACKAGE_SPEC];
  const command = `${cmd} ${args.join(" ")}`;

  if (options.dryRun) {
    log.info(`[dry run] Would run: ${command}`);
    outro("Re-run without --dry-run to upgrade.");
    return { exitCode: 0 };
  }

  if (isTTY && !options.yes) {
    const ok = await confirm({ message: `Run \`${command}\`?` });
    if (isCancel(ok) || !ok) {
      log.warn("Upgrade cancelled.");
      return { exitCode: 4 };
    }
  }

  log.info(`Running: ${command}`);
  const { status } = runInstall(cmd, args);
  if (status !== 0) {
    const lines = [`\`${command}\` exited with code ${status ?? "null"}.`];
    if (process.platform === "win32") {
      // The running launcher (outputease.exe) is file-locked while in use on Windows,
      // so an in-place global replace can fail even though the package may have updated.
      lines.push("The running launcher (outputease.exe) can't be replaced while in use.");
    }
    lines.push(
      "Open a NEW terminal and run:",
      `  ${command}`,
      "Then verify with: outputease --version",
    );
    log.error(lines.join("\n"));
    return { exitCode: 1 };
  }

  log.success(`Upgraded toward ${latest}. Verify with: outputease --version`);
  // The new CLI changes no project by itself: each project picks up the templates on update.
  log.info("Then run `outputease update` in each project to apply the new templates.");
  outro("Done.");
  return { exitCode: 0 };
}
