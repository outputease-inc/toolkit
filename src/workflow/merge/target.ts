/**
 * The file a merge works on, and what a merge gives (data-model §4; research R13).
 *
 * The file is the user's. One that is not plain text in a file of the project's own is left as it
 * is and reported, and a write replaces the whole file at once, so that a run stopped half way
 * leaves the old text or the new one.
 */
import { isUtf8 } from "node:buffer";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  MOST_CONFIG_BYTES,
  NotPlainFileError,
  type ParsedForm,
  readPlainFile,
  refusalOf,
} from "../../plain-file";
import { escapesTarget, moveToNewPath } from "../../scaffold/writer";

/** What stands at a merged file's path. */
export type MergeTarget =
  | { readonly kind: "absent" }
  /** The whole file, byte order mark included: written back as UTF-8, it is the same bytes. */
  | { readonly kind: "text"; readonly text: string }
  /**
   * Nothing can be merged into it. `reason` is a clause that follows the file's name. `text` is what a
   * read-only file says, or one that `isFull`, which can have every entry already. A link has none, because
   * git does not follow one at `.gitignore`.
   */
  | {
      readonly kind: "unusable";
      readonly reason: string;
      readonly text?: string;
      /** Whether it can be read and written, and could not be read with the toolkit's entries in it. */
      readonly isFull?: boolean;
      /** Whether it is a plain file that was not read, because it is too large or has too much in it. */
      readonly isTooMuch?: boolean;
    };

/** Entries that the toolkit does not put in, for the user to add. */
interface LeftToUser {
  /** Why, as a clause that follows the file's name. */
  readonly reason: string;
  /** The text to add, over several lines. Empty when every entry is recorded already. */
  readonly add: string;
  /** The ids of the entries in `add`. */
  readonly missing: readonly string[];
}

/**
 * Entries left out of a file whose other entries are merged as usual: OpenCode's asks, where the
 * user's own settings decide (L28, L65). None is recorded by it, and none leaves the record.
 *
 * `missing` is empty beside a text to add when nothing is wrong without them. The user then needs
 * them only after changing the setting that `reason` names.
 */
export interface ByHand extends LeftToUser {
  /** The file that `reason` and `add` are about: this one, or another of the project's. */
  readonly path: string;
}

/** The outcome for one file. Nothing is written yet: `writeMergeTarget` does that. */
export type MergeResult = { readonly byHand?: readonly ByHand[] } & (
  | {
      readonly kind: "merged";
      /** The file's new text, or null when the file stays as it is. */
      readonly text: string | null;
      /** The ids to record for the file. An entry the user has taken out since stays among them. */
      readonly owned: readonly string[];
      /** The ids of the entries put in, taken out and replaced on this run. */
      readonly added: readonly string[];
      readonly removed: readonly string[];
      readonly refreshed: readonly string[];
      /**
       * The recorded ids that the toolkit still has and that are not in the file. The user took them out,
       * or they never were in it: the record can come from somebody else.
       */
      readonly lacking: readonly string[];
    }
  /** The file is left as it is, and the user adds the entries. */
  | (LeftToUser & {
      readonly kind: "skipped";
      /** The ids recorded before, unchanged. */
      readonly owned: readonly string[];
    })
);

/** Whether a file is text: UTF-8, with no NUL byte, which plain text never has. */
export const isText = (bytes: Buffer): boolean => isUtf8(bytes) && !bytes.includes(0);

/** Why a file that is not text is not read, as a clause that follows its name. */
export const NOT_TEXT = "it is not saved as UTF-8 text";

const unusable = (reason: string): MergeTarget => ({ kind: "unusable", reason });

/** What a merge parses a file as. Any other is only text to it. */
function formOf(path: string): ParsedForm | undefined {
  if (path.endsWith(".toml")) return "toml";
  return /\.jsonc?$/.test(path) ? "json" : undefined;
}

/** Reads a merged file. `path` is relative to the project, which may not exist yet. Read-only. */
export function readMergeTarget(projectRoot: string, path: string): MergeTarget {
  if (!existsSync(projectRoot)) return { kind: "absent" };
  const full = join(projectRoot, path);
  const folder = dirname(full);
  try {
    // First, because below a file Linux reports a fault and Windows reports nothing there.
    if (statSync(folder, { throwIfNoEntry: false })?.isDirectory() === false) {
      return unusable(`it cannot be made, because ${dirname(path)} is a file and not a folder`);
    }
    const entry = lstatSync(full, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) return unusable("it is a link, not a file of its own");
    if (escapesTarget(full, realpathSync(projectRoot))) {
      return unusable("its folder is a link that does not lead to a folder in this project");
    }
    if (entry === undefined) return { kind: "absent" };
    if (!entry.isFile()) return unusable("it is a folder, or something else that is not a file");
    const bytes = readPlainFile(full, MOST_CONFIG_BYTES, formOf(path));
    if (!isText(bytes)) return unusable(NOT_TEXT);
    const text = bytes.toString("utf8");
    try {
      accessSync(full, constants.W_OK);
    } catch {
      return { kind: "unusable", reason: "it is read only", text };
    }
    return { kind: "text", text };
  } catch (err) {
    // That it is a file is known by now, so what is left is a limit.
    if (err instanceof NotPlainFileError) {
      return { kind: "unusable", reason: err.issue, isTooMuch: true };
    }
    return unusable(`it cannot be read (${(err as Error).message})`);
  }
}

/** Why the next run could not read `text` at `path`, as a clause that says what it would be, or null. */
export const unreadable = (path: string, text: string): string | null =>
  refusalOf(text, MOST_CONFIG_BYTES, formOf(path));

export const messageOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

/** Why a file was not written, as a sentence. The system's own messages do not always name it. */
export function unwritten(path: string, err: unknown): string {
  const { code } = err as NodeJS.ErrnoException;
  return code === undefined ? messageOf(err) : `${path} could not be written (${messageOf(err)}).`;
}

/**
 * Writes a merge's text over `target`, which `readMergeTarget` gave and the text was made from,
 * and makes the file's folder when it needs one. It throws, and leaves the file alone, when the
 * file is not what was read any more: the user may have saved it while the plan was on screen.
 *
 * A script that `runs` can be run by whoever can read it.
 */
export function writeMergeTarget(
  projectRoot: string,
  path: string,
  target: MergeTarget,
  text: string,
  runs = false,
): void {
  if (target.kind === "unusable") throw new Error(`${path} was not written: ${target.reason}.`);
  const changed = () =>
    new Error(`${path} changed while this command ran, so it was left as it is.`);
  if (!isDeepStrictEqual(readMergeTarget(projectRoot, path), target)) throw changed();
  const full = join(projectRoot, path);
  const beside = `${full}.tmp-${process.pid}-${Date.now()}`;
  mkdirSync(dirname(full), { recursive: true });
  try {
    // From the start no more open than the file it replaces, which may hold a token.
    const plain = target.kind === "text" ? statSync(full).mode & 0o777 : 0o666;
    const mode = runs ? plain | ((plain & 0o444) >> 2) : plain;
    writeFileSync(beside, text, { flag: "wx", mode });
    if (target.kind === "text") {
      chmodSync(beside, mode);
      renameSync(beside, full);
    } else {
      moveToNewPath(beside, full);
    }
  } catch (err) {
    rmSync(beside, { force: true });
    throw (err as NodeJS.ErrnoException).code === "EEXIST" ? changed() : err;
  }
}
