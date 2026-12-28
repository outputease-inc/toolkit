import * as fs from "node:fs";
import { dirname, join, relative } from "node:path";
import {
  type GeneratedFile,
  type GenerateOptions,
  generate,
  MANIFEST_PATH,
  manifestText,
} from "../agents/generate";
import { type RecordedFile, readGeneratedRecord } from "../agents/record";
import {
  CODEX_EXPLICIT_ONLY_POLICY_YAML,
  LINKED_SOURCE,
  parseFrontmatterFields,
  splitFrontmatter,
} from "../agents/source";
import type { SourceNotes } from "../agents/source-notes";
import type { EmittedFile } from "../agents/types";
import { isExecutable, makeExecutable } from "../executable";
import { MOST_CONFIG_BYTES, readPlainFile } from "../plain-file";
import { crossesLink, entryAt, escapesTarget, isInProject } from "../scaffold/writer";
import type { AgentTargetId } from "../schema/agent-targets";
import { printable } from "../workflow/printable";
import { type Baseline, baselineHash, sha256 } from "./baseline";
import { isWritten } from "./commit";
import { computeDiff } from "./diff";
import { type StagingDir, stageFile } from "./stage";
import type { PlannedAction } from "./types";
import {
  hasUserOwnedKeys,
  type OwnedKeys,
  ownedKeysBeside,
  withLocalOwnedKeys,
} from "./user-owned";

/**
 * What `outputease update` does with the files that are generated from `.agents/`. They are compared
 * three ways like the toolkit's own files, with the manifest of `agents generate` as the record of what
 * was last written, so an edit in one is kept where `generate` would replace it.
 *
 * Nothing here writes to the project. The texts come from a copy of `.agents/` that has the newer source
 * files already, and they are staged for `commitActions`. The caller names each of their paths in its
 * `noLinks`.
 */

export interface PlanGeneratedOptions {
  projectRoot: string;
  staging: StagingDir;
  /** The refresh of `.agents/`, with the user's answers in it. */
  sourceActions: readonly PlannedAction[];
  /** The agents of the project's manifest. */
  targets: AgentTargetId[];
}

export interface GeneratedPlan {
  /**
   * One for each generated file, but none for a file behind a link, which is never written. An `update`
   * or a `skip` has the `source` of its file, except for one in `notOurs`. Before them, an `add` for each
   * file that `.agents/` itself lacks (`addPolicies`).
   */
  actions: PlannedAction[];
  /** The user's own files where one is generated: kept, and for `ownFilesMessage` to name. */
  notOurs: GeneratedFile[];
  /** The others: each generated file that is there once `actions` are done, and not behind a link. */
  files: GeneratedFile[];
  /** What `agents generate` says of the source as it will be. */
  notes: SourceNotes;
  /** For `recordFiles`. */
  generated: Generated;
}

/** What `recordFiles` needs of the plan. */
export interface Generated {
  staging: StagingDir;
  options: GenerateOptions;
}

export interface RecordPlan {
  /** The two reports and, last, the manifest, each only when its text changes. */
  actions: PlannedAction[];
  /** `GenerateResult.linked`, for `linkedFilesMessage`. */
  linked: string[];
}

/** Works out what becomes of each generated file once `sourceActions` are done. */
export async function planGenerated(
  opts: PlanGeneratedOptions,
): Promise<GeneratedPlan | { errors: string[] }> {
  const { projectRoot, staging, sourceActions, targets } = opts;
  const own = join(projectRoot, ".agents");
  // The copy of a link is no copy: what is written there would land where the link leads.
  if (crossesLink(projectRoot, ".agents")) return { errors: [LINKED_SOURCE] };
  const agentsDir = nextSource(own, staging, sourceActions);
  const policies = await addPolicies(agentsDir, staging);
  const options = { agentsDir, repoRoot: projectRoot, targets, dryRun: true };
  const next = generate(options);
  if (next.exitCode !== 0) {
    return { errors: next.errors.map((error) => error.replaceAll(agentsDir, own)) };
  }

  const files = next.emitted.filter((file) => !crossesLink(projectRoot, file.path));
  const absOf = ({ path }: GeneratedFile) => join(projectRoot, ...path.split("/"));
  const inTheWay = files.filter((file) => entryAt(absOf(file))?.isFile() === false);
  if (inTheWay.length > 0) {
    return { errors: inTheWay.map(({ path }) => printable(`${path} is there and is not a file`)) };
  }

  const owned = ownedKeysBeside(next.emitted);
  const record = readGeneratedRecord(agentsDir);
  const notOurs = new Set(next.notOurs.map((file) => file.path));
  const baseline: Baseline = {};
  for (const file of files) {
    const abs = absOf(file);
    const local = fs.existsSync(abs) ? fs.readFileSync(abs) : undefined;
    const data = withLocalOwnedKeys(file.path, file.content, local, owned);
    await stageFile(staging, file.path, data, file.isExecutable);
    // Without an entry it is added again: nothing of the user's is in a file that is not there, and
    // the way to be rid of one is to take out its source.
    if (!local) continue;
    const last = record?.files.get(file.path) ?? record?.leftOut.get(file.path);
    if (notOurs.has(file.path)) {
      // As if it came from this text, so that there is nothing to ask.
      baseline[file.path] = baselineHash(file.path, file.content, owned);
    } else if (last) {
      const source = sourceOnDisk(projectRoot, file);
      baseline[file.path] = lastWritten(file, last, { local, source }, owned);
    }
  }

  const planned = await computeDiff({
    projectRoot,
    stagedRoot: staging.path,
    scope: { directories: [], rootFiles: files.map((file) => file.path) },
    baseline,
    ownedKeys: owned,
  });
  const sources = new Map(files.map((file) => [file.path, file.source]));
  const actions = planned.map((action) =>
    action.kind === "add" || notOurs.has(action.targetPath)
      ? action
      : { ...action, source: sources.get(action.targetPath) },
  );
  return {
    actions: [...policies, ...actions],
    notOurs: next.notOurs,
    files: files.filter((file) => !notOurs.has(file.path)),
    notes: next,
    generated: { staging, options },
  };
}

/**
 * The manifest and the two reports that go with a plan once the questions in it are answered. A file
 * that is kept keeps its record, so that it still counts as edited on the next run.
 */
export async function recordFiles(
  { staging, options }: Generated,
  resolved: readonly PlannedAction[],
): Promise<RecordPlan> {
  const keep = new Set(
    resolved.filter((action) => !isWritten(action)).map((action) => action.targetPath),
  );
  // `generate` itself says what its record would be. A kept file with the right text counts as written.
  const { errors, linked, manifest, meta } = generate({ ...options, keep });
  if (!manifest) throw new Error(errors.join("; "));

  const files = [...meta, { path: MANIFEST_PATH, content: manifestText(manifest) }];
  for (const file of files) await stageFile(staging, file.path, file.content);
  // One that is a link is a `skip` here, and in `linked`.
  const planned = await computeDiff({
    projectRoot: options.repoRoot,
    stagedRoot: staging.path,
    scope: { directories: [], rootFiles: files.map((file) => file.path) },
  });
  const actions = planned
    .filter((action) => action.kind !== "skip")
    .map(
      (action): PlannedAction =>
        // Nobody edits these, and `generate` replaces them too.
        action.kind === "update"
          ? { ...action, hadLocalEdits: false, resolution: "overwrite" }
          : action,
    );
  return { actions, linked };
}

/**
 * Makes the copy of the project's `.agents/` as it is once `sourceActions` are done. Returns its path. Like
 * `stageFile` it has no pause.
 */
function nextSource(
  own: string,
  staging: StagingDir,
  sourceActions: readonly PlannedAction[],
): string {
  // No update scope has such a name, so no diff walks it.
  const root = fs.mkdtempSync(join(staging.path, ".next-"));
  const agentsDir = join(root, ".agents");
  copyWithLinks(own, agentsDir, (link) => linkInCopy(link, own, agentsDir));
  const realRoot = fs.realpathSync(root);
  for (const action of sourceActions.filter(isWritten)) {
    const abs = join(root, ...action.targetPath.split("/"));
    // A link in there can lead back into the project. `generate` reads nothing through such a one.
    if (escapesTarget(abs, realRoot)) continue;
    fs.mkdirSync(dirname(abs), { recursive: true });
    // Not copyFileSync, which would bring the permissions too: the batch leaves the project's as they are.
    fs.writeFileSync(abs, fs.readFileSync(action.sourcePath));
  }
  return agentsDir;
}

/**
 * A skill that only the user may start needs a Codex policy that says so, or `generate` refuses the whole
 * source. Toolkit 0.4 wrote none, and the refresh brings one only for the skills that the toolkit still
 * has. This puts the missing ones in the copy, and returns what that adds to the project.
 */
async function addPolicies(agentsDir: string, staging: StagingDir): Promise<PlannedAction[]> {
  const skills = join(agentsDir, "skills");
  const names = entryAt(skills)?.isDirectory() ? fs.readdirSync(skills).sort() : [];
  const actions: PlannedAction[] = [];
  for (const name of names) {
    const rel = `skills/${name}/agents/openai.yaml`;
    const isThere = entryAt(join(agentsDir, rel)) || crossesLink(agentsDir, rel);
    if (isThere || !isForUserAlone(join(skills, name, "SKILL.md"))) continue;
    const targetPath = `.agents/${rel}`;
    await stageFile(staging, targetPath, CODEX_EXPLICIT_ONLY_POLICY_YAML);
    const sourcePath = join(staging.path, targetPath);
    fs.mkdirSync(join(skills, name, "agents"), { recursive: true });
    fs.copyFileSync(sourcePath, join(agentsDir, rel));
    actions.push({ kind: "add", targetPath, sourcePath });
  }
  return actions;
}

/** Whether only the user may start the skill in this file. One that cannot be read is for `generate` to refuse. */
function isForUserAlone(file: string): boolean {
  if (!entryAt(file)?.isFile()) return false;
  try {
    const text = readPlainFile(file, MOST_CONFIG_BYTES).toString("utf-8");
    const { rawFrontmatter } = splitFrontmatter(text);
    return parseFrontmatterFields(rawFrontmatter)["disable-model-invocation"] === true;
  } catch {
    return false;
  }
}

/**
 * Copies a file, a folder or a link, which stays a link: `generate` refuses one that leads out of
 * `.agents/`, and would not know it from a copy of what is there. Not `cpSync`, which has a read-only
 * folder read-only in the copy too, where nothing could then be changed or removed.
 */
function copyWithLinks(from: string, to: string, targetOf: (link: string) => string): void {
  const entry = fs.lstatSync(from);
  if (entry.isSymbolicLink()) {
    fs.symlinkSync(targetOf(from), to);
  } else if (entry.isDirectory()) {
    fs.mkdirSync(to);
    for (const name of fs.readdirSync(from)) {
      copyWithLinks(join(from, name), join(to, name), targetOf);
    }
  } else if (entry.isFile()) {
    fs.writeFileSync(to, fs.readFileSync(from));
    if (isExecutable(from)) makeExecutable(to);
  }
}

/**
 * Where a link of `own` leads in `copy`: for a place in `own`, to the same place there. As it stands, a whole
 * path or one through the project's own folder would lead out of the copy, and be left out or refused where
 * `generate` reads it.
 */
function linkInCopy(link: string, own: string, copy: string): string {
  if (fs.existsSync(link)) {
    const [real, realOwn] = [fs.realpathSync(link), fs.realpathSync(own)];
    if (isInProject(real, realOwn)) return join(copy, relative(realOwn, real));
  }
  return fs.readlinkSync(link);
}

/** The project's own source of a generated file, from before this update. Undefined where it is behind a link. */
function sourceOnDisk(projectRoot: string, { source }: EmittedFile): Buffer | undefined {
  const abs = join(projectRoot, ...source.split("/"));
  if (crossesLink(projectRoot, source) || !entryAt(abs)?.isFile()) return undefined;
  return fs.readFileSync(abs);
}

/**
 * The hash of what was last written at a path, as `computeDiff` compares it. A file with keys of the
 * user's is hashed without them. The record has that hash since toolkit 0.7. For an older one it is
 * taken from a text with the recorded bytes: the file as it was left, or its source, of which the
 * settings are a plain copy.
 */
function lastWritten(
  { path }: EmittedFile,
  last: RecordedFile,
  { local, source }: { local: Buffer; source: Buffer | undefined },
  owned: OwnedKeys,
): string {
  if (!hasUserOwnedKeys(path, owned)) return last.sha256;
  if (sha256(local) === last.sha256) return baselineHash(path, local, owned);
  if (last.baseline) return last.baseline;
  return source && sha256(source) === last.sha256 ? baselineHash(path, source, owned) : last.sha256;
}
