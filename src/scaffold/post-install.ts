import { existsSync } from "node:fs";
import { join } from "node:path";
import * as p from "@clack/prompts";
import pc from "picocolors";
import { linkedFilesMessage } from "../agents/generate";
import { SPEC_KIT_DONE, SPEC_KIT_STARTS } from "../cli/commands/init/text";
import type { PostInstallResult } from "../schema/scaffold";
import { ensureSpecKit, installUv, isUvAvailable } from "../speckit/install";
import { hearStops } from "../stop-signals";

// Re-exported for the two pre-existing importers (scaffold/summary.ts,
// scaffold/post-install.test.ts). The uv / git /
// spec-kit toolchain now lives in src/speckit/install.ts so `outputease speckit`
// can bootstrap it standalone without an import cycle through this module.
// `isUvAvailable` is BOTH imported (local binding for runPostInstall) and
// re-exported (for post-install.test.ts). That pair is legal ESM and
// legal TS - `export ... from` introduces no local binding, so there is no
// duplicate-identifier conflict. Verified with tsc --noEmit during review.
export {
  detectScriptType,
  isSpecifyAvailable,
  isUvAvailable,
  windowsPowerShellEnv,
} from "../speckit/install";

/**
 * Says what is being done, one line for each. Not clack's spinner: that one takes the keyboard for itself,
 * so Ctrl+C would stop neither the program that init waits for nor init, and it cannot turn meanwhile.
 */
const step = (text: string) => p.log.step(text);
const STEPS = { start: step, message: step, stop: step };

export interface PostInstallOptions {
  targetDir: string;
  projectName: string;
  uv: boolean;
  specKit: boolean;
  dryRun: boolean;
  /**
   * spec-kit `--integration` value (spec 008, T061 / [C5]). Defaults to `claude`
   * (the pre-feature behavior). For a multi-agent scaffold the caller passes the
   * primary selected agent so spec-kit installs its commands for that harness.
   */
  specKitIntegration?: string;
  /**
   * init's `--force`. Without it a `.specify/` that is already there is left alone: init keeps
   * every file it did not create, and `specify init --here --force` would overwrite it.
   */
  force?: boolean;
}

/**
 * Injection seam for tests. Production always uses the real implementations; overriding
 * them lets the delegation be verified without a network round-trip, without a real uv on
 * the box, and without mutating the developer's global `specify-cli`.
 */
export interface PostInstallDeps {
  ensureSpecKit?: typeof ensureSpecKit;
  installUv?: typeof installUv;
  isUvAvailable?: typeof isUvAvailable;
}

/**
 * Whether init leaves the `.specify/` in this folder alone. One that is there when init asks
 * predates it: the scaffold renders nothing under it, so the answer is the same before the writer
 * ran and after. Without --force it is kept like any other file init did not create, since
 * spec-kit's `init --here --force` would merge its templates over a customised one after rollback
 * could no longer undo it. Nothing needs uv then.
 */
export function keepsSpecKit(targetDir: string, force = false): boolean {
  return !force && existsSync(join(targetDir, ".specify"));
}

/**
 * Run post-scaffold installation steps:
 * 1. Check/install uv
 * 2. Install spec-kit via uv
 * 3. Run specify init
 */
export async function runPostInstall(
  options: PostInstallOptions,
  deps: PostInstallDeps = {},
): Promise<PostInstallResult> {
  const result: PostInstallResult = {
    uvInstalled: false,
    specKitInstalled: false,
    specifyInitRan: false,
    errors: [],
  };

  const uvThere = deps.isUvAvailable ?? isUvAvailable;

  const keepSpecKit = keepsSpecKit(options.targetDir, options.force);

  if (options.dryRun) {
    result.planned = {
      uv: options.uv && !uvThere(),
      specKit: options.uv && options.specKit && !keepSpecKit,
    };
    return result;
  }

  if (!options.uv && !options.specKit) return result;

  // Step 1: Ensure uv is available
  if (options.uv) {
    const spinner = STEPS;
    spinner.start("Checking for uv...");

    if (uvThere()) {
      spinner.stop("uv found");
      result.uvInstalled = true;
    } else {
      spinner.message("Installing uv...");
      try {
        const uvResult = (deps.installUv ?? installUv)();
        if (uvResult.ok) {
          spinner.stop("uv installed");
          result.uvInstalled = true;
        } else {
          spinner.stop(pc.yellow("uv installation failed, so spec-kit is left out"));
          result.errors.push(`uv install failed: ${uvResult.stderr}`);
          return result;
        }
      } catch (err) {
        spinner.stop(pc.yellow("uv installation failed, so spec-kit is left out"));
        result.errors.push(`uv install error: ${err instanceof Error ? err.message : String(err)}`);
        return result;
      }
    }
  }

  // Steps 2+3: install spec-kit at the pinned ref, run `specify init`, apply the
  // archive-aware numbering overlay, re-bridge codex, regenerate agent configs.
  // All of it lives in ensureSpecKit so `outputease speckit init` gets the identical
  // flow standalone (spec 2026-07-24 5.7).
  //
  // The `result.uvInstalled` gate is DELIBERATE, not vestigial: `--no-uv` is documented
  // as "also skips spec-kit" (cli/index.ts). ensureSpecKit self-bootstraps uv for the
  // STANDALONE `outputease speckit` path only; on the scaffold path the user's uv opt-out
  // is authoritative. At this point `result.uvInstalled` is exactly `options.uv` — step 1
  // returns early on every failure — so this is a pure no-op guard, not a second check.
  // A kept spec-kit is not gated on it, because init asks for no uv there.
  if (options.specKit && keepSpecKit) {
    p.log.info("spec-kit already present; run `outputease speckit refresh` to update it.");
  } else if (options.specKit && result.uvInstalled) {
    const ensureImpl = deps.ensureSpecKit ?? ensureSpecKit;
    const spinner = STEPS;
    spinner.start(SPEC_KIT_STARTS);
    // Recorded before the call so the summary can name the right command, or the right
    // retry, even when the install fails.
    const integration = options.specKitIntegration ?? "claude";
    result.specKitIntegration = integration;

    try {
      const specKit = await ensureImpl({
        targetDir: options.targetDir,
        integration,
        mode: "init",
      });
      // A stop during it is heard only now, and is no failure of spec-kit's.
      await hearStops();
      result.specKit = specKit;
      result.specKitInstalled = specKit.installed;
      result.specifyInitRan = specKit.initialized;
      result.errors.push(...specKit.errors);
      if (specKit.linked) p.log.warn(linkedFilesMessage(specKit.linked, "init"));
      if (specKit.initialized && specKit.errors.length === 0) {
        spinner.stop(SPEC_KIT_DONE);
      } else if (specKit.initialized) {
        spinner.stop(pc.yellow(`${SPEC_KIT_DONE} with warnings`));
      } else {
        spinner.stop(pc.yellow("spec-kit setup failed, and .specify/ may need manual setup"));
      }
    } catch (err) {
      spinner.stop(pc.yellow("spec-kit setup failed"));
      result.errors.push(
        `spec-kit setup error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return result;
}
