import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { platform } from "node:os";
import { basename, delimiter, join } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { clonedEnvSinglePath, userEnv } from "../platform";
import { runtimePrereqChecks } from "../tree/additive-routes";
import type { DecisionTreeLeaf, PrereqCheck } from "../tree/schema";
import { compareSemver } from "../version/compare";

/**
 * Per-leaf preflight: detect host-machine prerequisites for a scaffolded
 * project (Rust for Tauri, Xcode for Capacitor iOS, etc.) and surface them
 * to the user before scaffold writes happen.
 *
 * Soft-fail by design: missing required prereqs warn loudly and prompt the
 * caller to confirm continue, missing recommended prereqs warn only. We do
 * NOT attempt to install Rust / Xcode / Android SDK ourselves — they need
 * elevated permissions and platform-specific flows beyond what a generic
 * scaffolder should own.
 *
 * Detection mirrors the spawnSync + timeout pattern from `post-install.ts`.
 */

const SPAWN_TIMEOUT_MS = 10_000;

export interface PrereqResult {
  check: PrereqCheck;
  available: boolean;
  /** Detected version string when applicable (e.g. "20.11.0" for Node). */
  version?: string;
  /** Set when the check ran but failed a constraint (e.g. minVersion). */
  reason?: string;
}

export interface PreflightReport {
  /** Subset of results where severity = "required" and available = false. */
  blockingMissing: PrereqResult[];
  /** Subset of results where severity = "recommended" and available = false. */
  recommendedMissing: PrereqResult[];
  /** Every check that ran (including those that passed). */
  all: PrereqResult[];
}

export interface RunPreflightOptions {
  /**
   * The runtime the user picked in the additive-route question.
   * - `"node"` swaps any leaf-declared Bun check for Node.js + pnpm so the
   *   user gets accurate install hints for the toolchain they actually need.
   * - undefined or `"bun"` leaves the leaf's declared prereqs as-is.
   */
  runtime?: string;
  /** The project's package manager, where it is known. pnpm is asked for only where that is pnpm. */
  pm?: string;
}

// ---------------------------------------------------------------------------
// Detectors
// ---------------------------------------------------------------------------

function detectBinary(
  cmd: string,
  args: string[],
  env = clonedEnvSinglePath(),
): { ok: boolean; stdout?: string; stderr?: string } {
  try {
    const r = spawnSync(cmd, args, {
      stdio: "pipe",
      timeout: SPAWN_TIMEOUT_MS,
      env,
    });
    if (r.status === 0) {
      return { ok: true, stdout: r.stdout?.toString().trim(), stderr: r.stderr?.toString() };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

/** The reason given where the `node` on the PATH is not Node.js. */
export const NODE_STAND_IN = "the `node` command here is a stand-in that Bun provides";

/** `env` with the folder that Bun keeps its own `node` in (`/tmp/bun-node-0d9b296af`) off the PATH. */
function withoutBunNode(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const folders = (env.PATH ?? "").split(delimiter);
  const rest = folders.filter((folder) => !/^bun-node(?:-|$)/.test(basename(folder)));
  return { ...env, PATH: rest.join(delimiter) };
}

/** `reason` is left out only where there is no `node` at all. */
function detectNode(
  minVersion?: string,
  env = userEnv(),
): { ok: boolean; version?: string; reason?: string } {
  const version = detectBinary("node", ["--version"], env).stdout?.replace(/^v/, "") || undefined;
  // Bun puts a `node` of its own on the PATH where there is none, for example under `bunx`. It
  // answers "object" here, whether or not it gives a version, and is gone once the toolkit exits.
  const probe = detectBinary("node", ["-p", "typeof Bun"], env);
  if (!probe.ok && version === undefined) return { ok: false };
  if (probe.stdout !== "undefined") {
    // `bunx --bun` puts it in front of the Node.js that is installed, and that one stays.
    const rest = withoutBunNode(env);
    if (rest.PATH !== env.PATH) {
      const installed = detectNode(minVersion, rest);
      if (installed.ok || installed.reason !== undefined) return installed;
    }
    return { ok: false, version, reason: NODE_STAND_IN };
  }
  if (version === undefined) return { ok: false, reason: "It gives no version number" };
  if (minVersion && compareSemver(version, minVersion) < 0) {
    return {
      ok: false,
      version,
      reason: `Found ${version}, need >= ${minVersion}`,
    };
  }
  return { ok: true, version };
}

/** `reason` is set only where Java is too old or too new. */
function detectJava(
  minVersion: string,
  belowVersion: string,
): { ok: boolean; version?: string; reason?: string } {
  // Gradle takes the Java that JAVA_HOME names, and the one on the PATH only without it.
  const home = process.env.JAVA_HOME;
  const java = detectBinary(home ? join(home, "bin", "java") : "java", ["-version"], userEnv());
  if (!java.ok) return { ok: false };
  // Java answers on stderr: `openjdk version "21.0.13" 2026-10-20`, and "1.8.0_391" for Java 8.
  const version = java.stderr?.match(/version "(\d+(?:\.\d+){0,2})/)?.[1];
  // The check is only advice, so a Java that gives no version number is taken as it is.
  if (version === undefined) return { ok: true };
  if (compareSemver(version, minVersion) < 0 || compareSemver(version, belowVersion) >= 0) {
    return { ok: false, version, reason: `Found ${version}, need ${minVersion}` };
  }
  return { ok: true, version };
}

export function runPrereqCheck(check: PrereqCheck): PrereqResult {
  const { detect } = check;
  switch (detect.kind) {
    case "binary": {
      const r = detectBinary(detect.cmd, detect.args ?? []);
      return { check, available: r.ok, version: r.stdout };
    }
    case "node": {
      const r = detectNode(detect.minVersion);
      return {
        check,
        available: r.ok,
        version: r.version,
        reason: r.reason,
      };
    }
    case "bun": {
      // Not on the user's PATH, which a Bun that the launcher has just installed is not on yet.
      const r = detectBinary("bun", ["--version"]);
      return { check, available: r.ok, version: r.stdout };
    }
    case "pnpm": {
      const r = detectBinary("pnpm", ["--version"], userEnv());
      return { check, available: r.ok, version: r.stdout };
    }
    case "java": {
      const r = detectJava(detect.minVersion, detect.belowVersion);
      return { check, available: r.ok, version: r.version, reason: r.reason };
    }
    default: {
      const _exhaustive: never = detect;
      throw new Error(`Unhandled prereq kind: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function isCheckApplicable(check: PrereqCheck): boolean {
  if (!check.appliesTo || check.appliesTo.length === 0) return true;
  return check.appliesTo.includes(platform() as "win32" | "darwin" | "linux");
}

/**
 * Write a JSON sidecar of the report when `OE_PREFLIGHT_REPORT_PATH` is set.
 * Used by E2E tests (Windows Sandbox) where PowerShell's `Start-Transcript`
 * doesn't reliably capture stdout from grandchild processes. The sidecar is
 * authoritative for automated assertions; the on-screen output is for humans.
 */
function maybeWriteSidecar(report: PreflightReport): void {
  const path = process.env.OE_PREFLIGHT_REPORT_PATH;
  if (!path) return;
  try {
    const payload = {
      schemaVersion: 1,
      writtenAt: new Date().toISOString(),
      summary: {
        totalChecks: report.all.length,
        blockingMissing: report.blockingMissing.length,
        recommendedMissing: report.recommendedMissing.length,
      },
      all: report.all.map((r) => ({
        name: r.check.name,
        detectKind: r.check.detect.kind,
        severity: r.check.severity,
        available: r.available,
        version: r.version,
        reason: r.reason,
        installHint: r.check.installHint,
      })),
    };
    writeFileSync(path, JSON.stringify(payload, null, 2));
  } catch {
    // Sidecar failure shouldn't break the user-facing flow.
  }
}

export function runPreflight(
  leaf: DecisionTreeLeaf,
  opts: RunPreflightOptions = {},
): PreflightReport {
  // The runtime swap lives with its registry in tree/additive-routes.ts, so adding a
  // runtime is a one-file change there; preflight only filters by host OS and runs.
  const checks: PrereqCheck[] = runtimePrereqChecks(leaf, opts.runtime, opts.pm).filter(
    isCheckApplicable,
  );

  const all = checks.map(runPrereqCheck);
  const report: PreflightReport = {
    all,
    blockingMissing: all.filter((r) => !r.available && r.check.severity === "required"),
    recommendedMissing: all.filter((r) => !r.available && r.check.severity === "recommended"),
  };
  maybeWriteSidecar(report);
  return report;
}

/**
 * Render the report and return whether any required prereqs are missing
 * (caller decides what to do — interactive confirm vs hard exit).
 *
 * Two output paths:
 * - Interactive TTY: clack `p.log.*` for the polished walk-through.
 * - Non-TTY (CI, PowerShell `Start-Transcript`, Bun-on-Windows pipe capture):
 *   plain `console.log` lines so the report appears in captured logs.
 *
 * clack writes via raw cursor manipulation that doesn't survive non-TTY
 * capture on Windows; the plain branch is the source of truth that
 * downstream tooling (E2E asserts, CI logs) can grep.
 */
export function displayPreflightReport(report: PreflightReport): boolean {
  const missing = [...report.blockingMissing, ...report.recommendedMissing];
  if (missing.length === 0) return false;

  const requiredCount = report.blockingMissing.length;
  const optionalCount = report.recommendedMissing.length;
  const isInteractive = process.stdout.isTTY === true;

  if (isInteractive) {
    const summary = buildSummaryLine(requiredCount, optionalCount);
    p.log.warn(summary);

    let index = 1;
    for (const r of report.blockingMissing) {
      p.log.message(formatItem(index, r, "required"));
      index += 1;
    }
    for (const r of report.recommendedMissing) {
      p.log.message(formatItem(index, r, "recommended"));
      index += 1;
    }

    if (requiredCount > 0) {
      p.log.message(
        pc.dim(
          "Install the required items above to scaffold a working project. Optional items can be installed later.",
        ),
      );
    } else {
      p.log.message(
        pc.dim(
          "Optional items are not blocking. You can install them later when you need the related feature.",
        ),
      );
    }
  } else {
    // Plain-text fallback. Drops colors + box-drawing but preserves every word
    // a TTY user would see, on its own line, so log scrapers can grep it.
    console.log(buildPlainSummaryLine(requiredCount, optionalCount));

    let index = 1;
    for (const r of report.blockingMissing) {
      for (const line of formatPlainItem(index, r, "required")) console.log(line);
      index += 1;
    }
    for (const r of report.recommendedMissing) {
      for (const line of formatPlainItem(index, r, "recommended")) console.log(line);
      index += 1;
    }

    if (requiredCount > 0) {
      console.log(
        "Install the required items above to scaffold a working project. Optional items can be installed later.",
      );
    } else {
      console.log(
        "Optional items are not blocking. You can install them later when you need the related feature.",
      );
    }
  }

  return requiredCount > 0;
}

function buildPlainSummaryLine(requiredCount: number, optionalCount: number): string {
  const parts: string[] = [];
  if (requiredCount > 0) {
    parts.push(`${requiredCount} required ${requiredCount === 1 ? "tool" : "tools"} missing`);
  }
  if (optionalCount > 0) {
    parts.push(`${optionalCount} optional ${optionalCount === 1 ? "tool" : "tools"} missing`);
  }
  return `Prerequisite check: ${parts.join(", ")}`;
}

function formatPlainItem(
  index: number,
  r: PrereqResult,
  kind: "required" | "recommended",
): string[] {
  const badge = kind === "required" ? "[required]" : "[optional]";
  const reasonSuffix = r.check.reason ? `: ${r.check.reason}` : "";
  const versionSuffix = r.reason ? ` [${r.reason}]` : "";
  const lines: string[] = [`${index}. ${badge} ${r.check.name}${reasonSuffix}${versionSuffix}`];
  if (r.check.installHint.command) {
    lines.push(`   install: ${r.check.installHint.command}`);
  }
  if (r.check.installHint.url) {
    lines.push(`   docs:    ${r.check.installHint.url}`);
  }
  return lines;
}

function buildSummaryLine(requiredCount: number, optionalCount: number): string {
  const parts: string[] = [];
  if (requiredCount > 0) {
    parts.push(
      pc.red(`${requiredCount} required ${requiredCount === 1 ? "tool" : "tools"} missing`),
    );
  }
  if (optionalCount > 0) {
    parts.push(
      pc.yellow(`${optionalCount} optional ${optionalCount === 1 ? "tool" : "tools"} missing`),
    );
  }
  return `Prerequisite check: ${parts.join(", ")}`;
}

function formatItem(index: number, r: PrereqResult, kind: "required" | "recommended"): string {
  const badge = kind === "required" ? pc.red("[required]") : pc.yellow("[optional]");
  const reasonSuffix = r.check.reason ? `: ${pc.dim(r.check.reason)}` : "";
  const versionSuffix = r.reason ? ` ${pc.dim(`[${r.reason}]`)}` : "";
  const header = `${index}. ${badge} ${pc.bold(r.check.name)}${reasonSuffix}${versionSuffix}`;
  const lines: string[] = [header];
  if (r.check.installHint.command) {
    lines.push(`   install: ${pc.cyan(r.check.installHint.command)}`);
  }
  if (r.check.installHint.url) {
    lines.push(`   docs:    ${pc.cyan(r.check.installHint.url)}`);
  }
  return lines.join("\n");
}
