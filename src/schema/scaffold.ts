import { z } from "zod";
import { type DevStackEntry, devStackRouteSchema } from "./dev-stacks";

/**
 * Zod schemas for scaffold entities.
 * See: archive/specs/001-toolkit-cli-scaffolding/data-model.md
 */

// --- FrameworkConfig ---

export const frameworkConfigSchema = z.object({
  framework: z.string().min(1),
  entryPoint: z.string().min(1),
  devCommand: z.string().min(1),
  buildCommand: z.string().min(1),
  directories: z.array(z.string()),
});

export type FrameworkConfig = z.infer<typeof frameworkConfigSchema>;

// --- PackageManagerConfig ---

export const packageManagerNameSchema = z.enum(["bun", "npm", "yarn", "pnpm"]);

export const packageManagerConfigSchema = z.object({
  name: packageManagerNameSchema,
  binary: z.string().min(1),
  run: z.string().min(1),
  /**
   * The prefix that runs a program the project has installed, at the version in its lockfile.
   * Never one that downloads (`pnpm dlx`, `yarn dlx`) or installs (a bare `pnpm exec`): a commit
   * would then need a network, and could be checked by another version than the one in CI.
   */
  exec: z.string().min(1),
  install: z.string().min(1),
  lockfile: z.string().min(1),
  packageManagerField: z.string().min(1),
});

export type PackageManagerName = z.infer<typeof packageManagerNameSchema>;
export type PackageManagerConfig = z.infer<typeof packageManagerConfigSchema>;

// --- ScaffoldScope ---

export const scaffoldScopeSchema = z.enum([
  "standalone",
  "workspace-app",
  "workspace-package",
  "monorepo",
]);

export type ScaffoldScope = z.infer<typeof scaffoldScopeSchema>;

/**
 * Maps internal 4-value scope to 3 user-facing UI choices.
 * "workspace-app" and "workspace-package" are both shown as
 * "Add to existing workspace" in the UI, differentiated by a follow-up prompt.
 */
export const UI_SCOPE_LABELS: Record<string, string> = {
  standalone: "Standalone app",
  workspace: "Add to existing workspace",
  monorepo: "Full Turborepo monorepo",
};

// --- ResolvedStack ---

export const resolvedStackSchema = z.object({
  leafId: z.string().min(1),
  route: devStackRouteSchema,
  additiveRoutes: z.array(devStackRouteSchema).optional(),
  platformKey: z.enum(["webApp", "contentSite", "mobileApp", "desktopApp", "tooling"]),
  tools: z.array(z.custom<DevStackEntry>()),
  dependencies: z.record(z.string(), z.string()),
  devDependencies: z.record(z.string(), z.string()),
  frameworkConfig: frameworkConfigSchema,
});

export type ResolvedStack = z.infer<typeof resolvedStackSchema>;

// --- ScaffoldContext ---

export const scaffoldContextSchema = z.object({
  projectName: z
    .string()
    .min(1)
    .max(214)
    .regex(/^[a-z0-9@][a-z0-9._\-/]*$/, "Must be a valid npm package name"),
  targetDir: z.string().min(1),
  scope: scaffoldScopeSchema,
  stack: resolvedStackSchema,
  packageManager: packageManagerConfigSchema,
  claudeCode: z.boolean(),
  specKit: z.boolean(),
  dryRun: z.boolean(),
});

export type ScaffoldContext = z.infer<typeof scaffoldContextSchema>;

// --- SpecKitResult ---

/**
 * Per-rule outcome of the post-fetch archive-aware-numbering overlay
 * (`src/speckit/overlay.ts`). `anchorMissing` and `verifyFailed` are the two
 * fail-loud shapes; `skipped` is the informational `required:false` + file-absent
 * case only, and `preset` a command for which a spec-kit preset has its own text.
 */
export const overlayOutcomeSchema = z.enum([
  "applied",
  "already",
  "skipped",
  "preset",
  "anchorMissing",
  "verifyFailed",
]);

export type OverlayOutcome = z.infer<typeof overlayOutcomeSchema>;

export const overlayOutcomeRecordSchema = z.object({
  /** Project-relative POSIX path of the patched file. */
  file: z.string(),
  outcome: overlayOutcomeSchema,
});

export type OverlayOutcomeRecord = z.infer<typeof overlayOutcomeRecordSchema>;

/** `GeneratedFile` in `src/agents/generate.ts`. */
const generatedFileSchema = z.object({ path: z.string(), source: z.string() });

export const specKitResultSchema = z.object({
  mode: z.enum(["init", "refresh", "verify"]),
  /** The pinned upstream ref this run installed/verified against. */
  upstreamRef: z.string(),
  uvReady: z.boolean(),
  installed: z.boolean(),
  initialized: z.boolean(),
  overlay: z.array(overlayOutcomeRecordSchema),
  /** Skill names bridged into `.agents/targets/codex/skills/`. */
  bridgedSkills: z.array(z.string()),
  /**
   * Skill names whose neutral source under `.agents/targets/claude/skills/` was created
   * or advanced to the freshly-installed upstream body (finding C1). Empty is the correct
   * result for an already-current project; it is NOT evidence the step was skipped.
   */
  refreshedSkills: z.array(z.string()),
  /** Agent config files regenerated, or null when regeneration did not run. */
  regenerated: z.number().int().nullable(),
  /**
   * In workflow mode only: every file of spec-kit's in the agents' folders, the copies for the agents
   * it was not installed for included. Project-relative, with forward slashes.
   */
  paths: z.array(z.string()).optional(),
  errors: z.array(z.string()),
  /** The links that specify must not write through, or copy from. With any, nothing was done. */
  linksInTheWay: z.array(z.string()).optional(),
  /** The generated files that were not written, because a link is in the way. No fault of the run. */
  linked: z.array(z.string()).optional(),
  /** The generated files that the user edited, left as they are. In no project without `.agents/`. */
  keptEdits: z.array(generatedFileSchema).optional(),
  /** The files, generated or not, that spec-kit wrote again, so that the user's changes in them are gone. */
  replacedEdits: z.array(z.string()).optional(),
  /** The user's own files where one would be generated, left as they are. */
  notOurs: z.array(generatedFileSchema).optional(),
  /** The other agents that still have spec-kit's commands of another version, by its names, and where. */
  leftBehind: z
    .array(z.object({ integration: z.string(), folders: z.array(z.string()) }))
    .optional(),
  /** The files of an older spec-kit for this agent that the run did not make again (`watchCommands`). */
  noLongerMade: z.array(z.string()).optional(),
  /** The skills of spec-kit's that Codex has twice after a run for it, by name (`codexTwice`). */
  codexTwice: z.array(z.string()).optional(),
});

export type SpecKitResult = z.infer<typeof specKitResultSchema>;

// --- PostInstallResult ---

export const postInstallResultSchema = z.object({
  uvInstalled: z.boolean(),
  specKitInstalled: z.boolean(),
  specifyInitRan: z.boolean(),
  errors: z.array(z.string()),
  /**
   * Detail from `ensureSpecKit`. Optional so a post-install that never reached the
   * spec-kit branch (uv declined, uv install failed) still parses.
   */
  specKit: specKitResultSchema.optional(),
  /** The spec-kit integration the run asked for; the summary derives the start command from it. */
  specKitIntegration: z.string().optional(),
  /** A dry run only: what the real run would install or set up on this machine. */
  planned: z.object({ uv: z.boolean(), specKit: z.boolean() }).optional(),
});

export type PostInstallResult = z.infer<typeof postInstallResultSchema>;

// --- RepositoryOutcome ---

/** What came of the new project's git repository. `said` is why, in git's own words where it has any. */
export const repositoryOutcomeSchema = z.union([
  /** On branch main, with a first commit. */
  z.object({ kind: z.literal("committed") }),
  /** On branch main, without a commit: the folder had other files, or git knows no name and email. */
  z.object({ kind: z.literal("repository"), why: z.enum(["your-files", "no-identity"]) }),
  /** The same: git did not make the commit. */
  z.object({ kind: z.literal("repository"), why: z.literal("refused"), said: z.string() }),
  /** None was made: the folder is one already. */
  z.object({ kind: z.literal("skipped"), why: z.literal("already") }),
  /** The same: git was not found, or does not work, and then said this. */
  z.object({ kind: z.literal("skipped"), why: z.literal("no-git"), said: z.string().optional() }),
  /** The same: the folder is in another repository, whose top folder is `top`. */
  z.object({ kind: z.literal("skipped"), why: z.literal("inside"), top: z.string() }),
  /** The same: git could not make it. */
  z.object({ kind: z.literal("skipped"), why: z.literal("fault"), said: z.string() }),
  /** A dry run only: the real run would make one, with a first commit or without. */
  z.object({ kind: z.literal("planned"), commit: z.boolean() }),
]);

export type RepositoryOutcome = z.infer<typeof repositoryOutcomeSchema>;

// --- NoCommitCheck ---

/** Why the project's own commit check is not set up in its repository (`whyNoCommitCheck`). */
export const noCommitCheckSchema = z.object({
  why: z.enum([
    /** The user's own commit-msg hook at `path` stays as it is. */
    "own-hook",
    /** The same, and it runs commitlint itself. */
    "own-check",
    /** git reads its hooks from the folder at `path`, by a core.hooksPath that is not the repository's own. */
    "other-folder",
  ]),
  path: z.string(),
});

export type NoCommitCheck = z.infer<typeof noCommitCheckSchema>;

// --- ScaffoldResult ---

export const scaffoldResultSchema = z.object({
  success: z.boolean(),
  projectName: z.string(),
  targetDir: z.string(),
  filesCreated: z.array(z.string()),
  filesModified: z.array(z.string()),
  /** Paths left untouched: protected and symlinked ones always, the rest without --force. */
  filesSkipped: z.array(z.string()).default([]),
  /** Pre-existing `.gitignore` files that init added its missing ignore rules to (no --force). */
  filesMerged: z.array(z.string()).default([]),
  dirsCreated: z.array(z.string()),
  /** What a new member of a workspace put in the workspace's own folder. The paths are absolute. */
  filesAtRoot: z.array(z.string()).default([]),
  /** What stays there although the toolkit has another one for its place. The paths are absolute. */
  keptAtRoot: z.array(z.string()).default([]),
  /** The recommended stack. Not all of it is installed. */
  stack: resolvedStackSchema,
  /** The dev-stacks names of what the project installs. */
  installedTools: z.array(z.string()).default([]),
  durationMs: z.number(),
  error: z.string().optional(),
  postInstall: postInstallResultSchema.optional(),
  /** Absent where init was not to make one: with `--no-git`, and in a workspace. */
  repository: repositoryOutcomeSchema.optional(),
  /** Absent where the install sets the commit check up, and where there is no repository to set it up in. */
  noCommitCheck: noCommitCheckSchema.optional(),
});

export type ScaffoldResult = z.infer<typeof scaffoldResultSchema>;

// --- RollbackEntry ---

export const rollbackEntrySchema = z.object({
  type: z.enum(["file-created", "dir-created", "file-modified"]),
  path: z.string().min(1),
  /** A modified file's bytes as read (rollback restores them as is), or its text as UTF-8. */
  originalContent: z
    .union([z.string(), z.custom<Uint8Array>((v) => v instanceof Uint8Array)])
    .optional(),
});

export type RollbackEntry = z.infer<typeof rollbackEntrySchema>;
