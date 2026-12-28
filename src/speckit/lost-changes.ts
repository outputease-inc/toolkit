import { readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { MOST_BYTES, readPlainFile } from "../plain-file";
import { isInProject } from "../scaffold/writer";
import { sha256 } from "../update/baseline";
import { hasNeutralSource } from "../update/neutral-source";
import { CODEX_ADAPTER_LINE } from "./codex-bridge";
import { commandFolders } from "./links";
import { applyOverlay, OVERLAY_RULES } from "./overlay";
import { SPECKIT_VERSION } from "./pin";
import { readRecords, SHARED_RECORD, type SpecKitRecord } from "./records";

const CLAUDE_SKILLS = ".claude/skills";
/** Where the toolkit copies those to, as the source that it generates each agent's from. */
const CLAUDE_SOURCE = ".agents/targets/claude/skills";
const CODEX_SOURCE = ".agents/targets/codex/skills";
/** What specify writes for any agent, but for its settings and the constitution, which it keeps. */
const SHARED = [".specify/templates", ".specify/scripts/bash", ".specify/scripts/powershell"];

function namesIn(folder: string): string[] {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
}

/**
 * The text of the file, with the line ends that specify writes, which git can change. Null where there is none.
 * One in the project has no limit, since nobody is told of a change in a file that is not read. Any other has
 * one: a cloned repository can bring a link to a file of the computer's, however large.
 */
function textAt(projectDir: string, path: string): string | null {
  try {
    const real = realpathSync(join(projectDir, path));
    const isIts = isInProject(real, realpathSync(projectDir));
    const bytes = readPlainFile(real, isIts ? Number.POSITIVE_INFINITY : MOST_BYTES);
    return bytes.toString("utf8").replaceAll("\r\n", "\n");
  } catch {
    return null;
  }
}

/**
 * Finds spec-kit's record that a file is in, or would be. That of another agent says nothing of the file:
 * it can be of an older version, since a run for one agent leaves it as it is.
 */
function recordsOf(projectDir: string, integration: string) {
  const records = new Map(readRecords(projectDir).map((record) => [record.of, record]));
  return (path: string): SpecKitRecord | undefined => {
    const agent = path.startsWith(`${CLAUDE_SKILLS}/`) ? "claude" : integration;
    // Spec-kit was not set up yet for an agent without one. The version is that of its last run then.
    const own = path.startsWith(".specify/") ? undefined : records.get(agent);
    return own ?? records.get(SHARED_RECORD);
  };
}

/** The files that specify writes for this agent, or the toolkit from those, as far as they are there. */
function filesOfSpecKit(projectDir: string, integration: string): string[] {
  const isGenerated = hasNeutralSource(projectDir);
  const folders = [
    // `editedGeneratedFiles` knows the edits in Claude Code's, where they are generated.
    ...commandFolders(integration).filter((folder) => !isGenerated || folder !== CLAUDE_SKILLS),
    ...(isGenerated ? [CLAUDE_SOURCE, CODEX_SOURCE] : []),
  ];
  const commands = folders.flatMap((folder) =>
    namesIn(join(projectDir, folder))
      .filter((name) => /^speckit[-.]/.test(name))
      .map((name) => `${folder}/${name}${folder.endsWith("/skills") ? "/SKILL.md" : ""}`),
  );
  const shared = SHARED.flatMap((folder) =>
    namesIn(join(projectDir, folder)).map((name) => `${folder}/${name}`),
  );
  return [...commands, ...shared];
}

/**
 * Whether the user can have changed the file, by its text before the run. One with spec-kit's own digest is as
 * spec-kit wrote it, and any other text is the user's. That cannot be said of a file that the toolkit changes
 * too, or that has no digest. Where a newer spec-kit has another text for such a file, the difference may be
 * only that, so it counts only where the version stays the same.
 */
function canBeChanged(path: string, text: string, recordOf: ReturnType<typeof recordsOf>): boolean {
  const original = path.replace(CLAUDE_SOURCE, CLAUDE_SKILLS).replace(CODEX_SOURCE, CLAUDE_SKILLS);
  const record = recordOf(original);
  const digest = record?.files[original];
  // Of the copies for Codex, whose text is specify's but for this line. No other file has it.
  if (sha256(text.replace(`${CODEX_ADAPTER_LINE}\n`, "")) === digest) return false;
  // `pin.ts` has the version that runs now.
  if (record?.version === SPECKIT_VERSION) return true;
  return digest !== undefined && !OVERLAY_RULES.some(({ file }) => file === original);
}

/** `text` with the toolkit's own change to that file, which it does not have where specify failed halfway. */
function withOverlay(path: string, text: string): string {
  const rule = OVERLAY_RULES.find(({ file }) => file === path);
  if (!rule) return text;
  try {
    return applyOverlay(text, rule);
  } catch {
    return text;
  }
}

/**
 * Looks at spec-kit's own files, for right before specify runs. What it returns names those in which a change
 * of the user's is gone since. `editedGeneratedFiles` finds none that was made where the toolkit says, in
 * `.agents/`: the source and what is generated from it are the same then.
 */
export function watchSpecKitFiles(projectDir: string, integration: string): () => string[] {
  const recordOf = recordsOf(projectDir, integration);
  const changed = filesOfSpecKit(projectDir, integration).flatMap((path) => {
    const text = textAt(projectDir, path);
    // Its digest, since the texts of all of them together can be too much to keep.
    return text !== null && canBeChanged(path, text, recordOf) ? [{ path, was: sha256(text) }] : [];
  });
  return () =>
    changed
      .filter(({ path, was }) => {
        const now = textAt(projectDir, path) ?? "";
        return sha256(now) !== was && sha256(withOverlay(path, now)) !== was;
      })
      .map(({ path }) => path)
      .sort();
}
