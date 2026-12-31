import * as fs from "node:fs";
import * as path from "node:path";
import { MOST_BYTES } from "../plain-file";
import { crossesLink, entryAt } from "../scaffold/writer";
import type { AgentTargetId } from "../schema/agent-targets";
import { hasNoSource } from "../speckit/links";
import { comparableContent, ownedKeysBeside } from "../update/user-owned";
import { gitPosition } from "../workflow/git";
import { printable } from "../workflow/printable";
import { generate, linkedFilesMessage, MANIFEST_PATH, recordedTargets } from "./generate";
import { ignoredByGit, submodulesIn } from "./git-ignored";
import { COPIED_SKILLS } from "./source";
import type { EmittedFile } from "./types";

/**
 * Drift check (spec 008, contracts/cli-agents.md). Regenerates in memory
 * (dry-run) and byte-compares against the working tree for every managed path,
 * the user's own keys in a settings file aside (`ownedKeysBeside`), plus detects
 * unmanaged committed files in generated-only directories. No writes, offline.
 * This is the deep tripwire (CI); the pre-commit hook runs a separate fast
 * manifest hash check.
 */

export interface DriftLine {
  kind: "missing" | "extra" | "content";
  path: string;
  /** Where in `.agents/` it is generated from. An extra file has none, nor have the two reports in there. */
  source?: string;
  /** It is the manifest and over `MOST_BYTES`, so the toolkit's hooks do not read it and refuse every edit. */
  tooLarge?: true;
  /** The path is a link or goes through one, so `agents generate` does not put it right. */
  isLinked?: true;
  /** The file is not as the toolkit last wrote it, so `agents generate` would drop an edit. */
  edited?: true;
  /** It is a file of the user's own (`GenerateResult.notOurs`), which `agents generate` leaves alone. */
  notOurs?: true;
  /**
   * An extra file that is part of a skill with its source in `.agents/skills/`, or with none yet. Any other
   * file among an agent's skills has no place there: nothing reads a loose one, and a folder without a
   * `SKILL.md` is a fault of the source.
   */
  ofSkill?: true;
}

/** A skill of spec-kit's for Claude Code. A refresh of spec-kit puts its source into `.agents/targets/claude/`. */
export const isSpecKitSkill = ({ path }: Pick<DriftLine, "path">): boolean =>
  /^\.claude\/skills\/speckit-[^/]+\/SKILL\.md$/.test(path);

export interface CheckResult {
  exitCode: 0 | 1 | 2;
  drift: DriftLine[];
  errors: string[];
  /** The links in `GenerateResult.notCopied`. They are no drift: `generate` leaves them out too. */
  unfollowed?: string[];
  /** Those in `GenerateResult.notCopied` that git has. Claude Code lacks them in every clone. */
  ignoredCopies?: string[];
  /** `GenerateResult.tokens`, which are no drift either. */
  tokens?: string[];
  /** `GenerateResult.gitFault`, where there is drift: one of the files may be a copy that nobody else needs. */
  gitFault?: string;
}

/** Local, ephemeral, or vendored files that are legitimately unmanaged. */
const EPHEMERAL =
  /(\.local\.|\.last-edits\.json|\.last-reads\.json|\/\.(claude|codex)\/\.last-(edits|reads)\/|scheduled_tasks\.lock|node_modules|\/worktrees\/)/;

/**
 * Of `candidates`, the paths git ignores AND does not track.
 *
 * The extra-file tripwire exists to catch unmanaged files *committed* into a
 * generated directory. A git-ignored, untracked file can never be committed, so
 * it is out of scope by construction — this is what keeps CLI-agent runtime
 * state (opencode's `package.json`/`package-lock.json`, Claude Code's
 * `scheduled_tasks.lock`) from tripping CI without growing a hand-maintained
 * denylist for every new tool.
 *
 * Two guards keep the widening honest:
 * - Only this project's OWN repo is consulted. A scaffolded project sitting in
 *   an ignored subtree of an enclosing repo (`sandbox/`) would otherwise read as
 *   entirely ignored, silencing extra-detection wholesale.
 * - Tracked paths are never skipped (`ignoredByGit`).
 *
 * Returns an empty set whenever git cannot answer, so the EPHEMERAL fallback
 * still governs scaffolded projects with no git.
 */
function unCommittable(repoRoot: string, candidates: string[]): Set<string> {
  if (candidates.length === 0 || gitPosition(repoRoot).kind !== "top") return new Set();
  return ignoredByGit(repoRoot, candidates);
}

/**
 * Of `candidates`, the copies of a skill's files whose source is in a submodule that is not there. A clone
 * has an empty folder in its place unless it was asked for the submodules, and CI often does not ask.
 */
function ofAbsentSubmodules(repoRoot: string, candidates: readonly string[]): Set<string> {
  const copies = candidates.filter((rel) => rel.startsWith(`${COPIED_SKILLS}/`));
  if (copies.length === 0) return new Set();
  const absent = submodulesIn(repoRoot).filter(
    (folder) => !fs.existsSync(path.join(repoRoot, folder, ".git")),
  );
  const sourceOf = (copy: string) => `.agents/skills${copy.slice(COPIED_SKILLS.length)}`;
  return new Set(copies.filter((rel) => absent.some((folder) => sourceOf(rel).startsWith(folder))));
}

/** The files below `rel` that are not ephemeral. A folder of those can hold more than a million. */
function* walkPosix(root: string, rel: string): Generator<string> {
  const abs = path.join(root, rel);
  // Not behind a link, where every file can be somebody else's.
  if (EPHEMERAL.test(`/${rel}/`) || !entryAt(abs)?.isDirectory()) return;
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    const childRel = `${rel}/${entry.name}`;
    if (entry.isDirectory()) yield* walkPosix(root, childRel);
    else if (!EPHEMERAL.test(`/${childRel}`)) yield childRel;
  }
}

export function check(opts: { agentsDir: string; repoRoot: string }): CheckResult {
  const { agentsDir, repoRoot } = opts;
  const manifest = path.join(agentsDir, "generated.manifest.json");

  if (!fs.existsSync(manifest)) {
    const why = crossesLink(repoRoot, MANIFEST_PATH)
      ? linkedFilesMessage([MANIFEST_PATH], "agents generate")
      : 'Run "outputease agents migrate" or "outputease agents generate" first';
    return { exitCode: 2, drift: [], errors: [`no manifest at ${agentsDir}. ${why}`] };
  }

  // Regenerate exactly the set this project produced (manifest targets), not the
  // phase default — a subset-scaffolded project must not report drift for targets
  // it never selected.
  let targets: AgentTargetId[] | undefined;
  try {
    targets = recordedTargets(agentsDir, "check");
  } catch (err) {
    return { exitCode: 1, drift: [], errors: [err instanceof Error ? err.message : String(err)] };
  }
  const gen = generate({ agentsDir, repoRoot, targets, dryRun: true });
  if (gen.exitCode === 2) return { exitCode: 2, drift: [], errors: gen.errors };
  if (gen.exitCode !== 0) return { exitCode: 1, drift: [], errors: gen.errors };

  const managed = new Set<string>();
  const all: (Pick<EmittedFile, "path" | "content"> & { source?: string })[] = [
    ...gen.emitted,
    ...gen.meta,
  ];

  const owned = ownedKeysBeside(gen.emitted);
  /** Whether the file at `abs` is what `agents generate` comes to. */
  const isCurrent = (file: Pick<EmittedFile, "path" | "content">, abs: string): boolean => {
    const compared = (data: string | Buffer) => comparableContent(file.path, data, owned);
    return compared(fs.readFileSync(abs)).equals(compared(file.content));
  };

  const edited = new Set(gen.replaced.map((file) => file.path));
  const notOurs = new Set(gen.notOurs.map((file) => file.path));
  const drift: DriftLine[] = [];
  if (fs.statSync(manifest).size > MOST_BYTES) {
    drift.push({ kind: "content", path: MANIFEST_PATH, tooLarge: true });
  }
  for (const file of all) {
    managed.add(file.path);
    const abs = path.join(repoRoot, ...file.path.split("/"));
    if (gen.linked.includes(file.path)) {
      const kind = fs.existsSync(abs) ? "content" : "missing";
      drift.push({ kind, path: file.path, source: file.source, isLinked: true });
    } else if (!fs.existsSync(abs)) {
      drift.push({ kind: "missing", path: file.path, source: file.source });
    } else if (!isCurrent(file, abs)) {
      drift.push({
        kind: "content",
        path: file.path,
        source: file.source,
        ...(edited.has(file.path) ? { edited: true } : {}),
        ...(notOurs.has(file.path) ? { notOurs: true } : {}),
      });
    }
  }

  // Unmanaged files committed into generated-only directories (e.g. .gemini, .codex, .claude). GitHub has
  // more in .github than Copilot's instructions, such as the project's own CI.
  const generatedDirs = new Set<string>();
  for (const managedPath of managed) {
    const seg = managedPath.split("/")[0];
    if (seg?.startsWith(".") && seg !== ".agents" && seg !== ".github") {
      if (managedPath.includes("/")) generatedDirs.add(seg);
    }
  }
  const candidates: string[] = [];
  for (const dir of generatedDirs) {
    for (const rel of walkPosix(repoRoot, dir)) {
      // A link to a folder with managed files stands for them, and they were looked at.
      const holdsManaged = () => [...managed].some((path) => path.startsWith(`${rel}/`));
      if (managed.has(rel) || holdsManaged()) continue;
      // Spec-kit puts these there itself, and a project commits them.
      if (hasNoSource(rel)) continue;
      candidates.push(rel);
    }
  }
  const sources = new Map(all.map((file) => [file.path, file.source]));
  /** `DriftLine.ofSkill` */
  const isOfSkill = (rel: string): boolean => {
    const [, folder = "", name = ""] = /^([^/]+\/skills\/([^/]+))\//.exec(rel) ?? [];
    if (name === "") return false;
    const skill = `${folder}/SKILL.md`;
    if (managed.has(skill)) return sources.get(skill)?.startsWith(".agents/skills/") === true;
    const isThere = (...parts: string[]) => entryAt(path.join(...parts))?.isFile() === true;
    // Beside one of the same name in `.agents/skills/`, it is this agent's own version.
    const hasOther = isThere(agentsDir, "skills", name, "SKILL.md");
    return isThere(repoRoot, skill) && !hasOther && !isSpecKitSkill({ path: skill });
  };
  const skip = new Set([
    ...unCommittable(repoRoot, candidates),
    ...ofAbsentSubmodules(repoRoot, candidates),
  ]);
  for (const rel of candidates) {
    if (skip.has(rel)) continue;
    drift.push({ kind: "extra", path: rel, ...(isOfSkill(rel) ? { ofSkill: true } : {}) });
  }

  drift.sort((a, b) => a.path.localeCompare(b.path));
  const { linked, ignoredCopies } = gen.notCopied;
  return {
    ...{ exitCode: drift.length > 0 ? 1 : 0, drift, errors: [] },
    ...(linked.length > 0 ? { unfollowed: linked } : {}),
    ...(ignoredCopies.length > 0 ? { ignoredCopies } : {}),
    ...(gen.tokens.length > 0 ? { tokens: gen.tokens } : {}),
    ...(gen.gitFault && drift.length > 0 ? { gitFault: gen.gitFault } : {}),
  };
}

/** Render a drift line: `! content <path> ← <source>`. */
export function formatDrift(line: DriftLine): string {
  const symbol = line.kind === "missing" ? "+" : line.kind === "extra" ? "-" : "!";
  const label = line.kind.padEnd(7);
  const pointer = line.source ? ` ← ${line.source}` : "";
  const large = line.tooLarge
    ? ` (over ${MOST_BYTES / 1024 / 1024} MB, which the toolkit's hooks do not read)`
    : "";
  const link = line.isLinked ? " (a link, or behind one)" : "";
  const edited = line.edited ? " (edited by hand)" : "";
  const own = line.notOurs ? " (the project's own)" : "";
  return printable(`${symbol} ${label} ${line.path}${pointer}${large}${link}${edited}${own}`);
}
