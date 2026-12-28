import { join } from "node:path";
import {
  type GenerateOptions,
  type GenerateResult,
  generate,
  readManifestTargets,
  writtenFiles,
} from "./generate";

export interface RegenerateOptions {
  /** Only multi-agent projects (those with a `.agents/` neutral source) regenerate. */
  multiAgent: boolean;
  dryRun: boolean;
  /** `GenerateOptions.keep`. */
  keep?: GenerateOptions["keep"];
}

/** What `GenerateResult` names, each list only where it has something. */
type NamedFiles = Partial<Pick<GenerateResult, "linked" | "kept" | "replaced" | "notOurs">>;

export interface RegenerateResult extends NamedFiles {
  /** How many files were written, or were right already. */
  regenerated: number | null;
  reason?: "no-manifest" | string;
}

/**
 * Regenerate every agent config from the neutral source, scoped to the project's own
 * target set (spec 008). Returns `regenerated` = file count, or a `reason` when it was
 * skipped/failed. Only runs for a multi-agent project outside dry-run.
 *
 * For `src/speckit/install.ts`, after the codex re-bridge. `outputease update` plans these
 * files itself, to keep the edited ones (`update/generated.ts`). Safe to run AFTER `specify init`:
 * `writeArtifacts` (`agents/generate.ts`) is mkdir + writeFile per file plus the
 * manifest — there is no prune or stale-output deletion anywhere in `generate.ts` or the
 * emitters, so it cannot delete the `.claude/skills/speckit-*` upstream just wrote.
 */
export function maybeRegenerate(cwd: string, opts: RegenerateOptions): RegenerateResult {
  if (!opts.multiAgent || opts.dryRun) return { regenerated: null };
  const agentsDir = join(cwd, ".agents");
  const targets = readManifestTargets(agentsDir);
  if (!targets) return { regenerated: null, reason: "no-manifest" };
  const gen = generate({ agentsDir, repoRoot: cwd, targets, keep: opts.keep });
  const { linked, kept, replaced, notOurs } = gen;
  return {
    ...(gen.exitCode === 0
      ? { regenerated: writtenFiles(gen).length }
      : { regenerated: null, reason: gen.errors.join("; ") }),
    ...(linked.length > 0 ? { linked } : {}),
    ...(kept.length > 0 ? { kept } : {}),
    ...(replaced.length > 0 ? { replaced } : {}),
    ...(notOurs.length > 0 ? { notOurs } : {}),
  };
}
