import { closeSync, openSync, readSync, statSync } from "node:fs";
import { withoutComments } from "./json-comments";
import { printable } from "./workflow/printable";

/**
 * The most that is read of a file that a program writes or that grows with the project: 5 MB, for a manifest,
 * a package.json, a lock file, or a file that is compared with a generated one, unless it is only a copy of a
 * file in `.agents/`. A manifest has about 460 bytes for each file, so one of this size would name more than
 * 10,000. With the worst text of 5 MB that `costOf` lets through, a command took less than 500 MB of memory, and
 * `agents migrate` 570 MB, as it keeps the settings more than once. It was up to 2 GB where a schema had a fault
 * to tell of every entry in a list, so such a list has a maximum too.
 */
export const MOST_BYTES = 5 * 1024 * 1024;

/**
 * The most that is read of a file that people write by hand: 1 MB, for the settings of the workflow, the files
 * that entries are merged into, the datasets, and each part of `.agents/` that is parsed. Claude Code's settings
 * there have `MOST_BYTES`, as the copy of them has. In the toolkit's own repository the largest is a dataset of
 * 207 KB, and in `.agents/` a skill of 34 KB. The hostile texts of 1 MB that were tried there took less than
 * 130 MB of memory, once `costOf` refused the one that took 900 MB. In a file that entries are merged into they
 * took up to 440 MB, as the merge keeps the place of each value. `commit-msg.cjs` and `setup.cjs`, which cannot
 * import this, read as much.
 */
export const MOST_CONFIG_BYTES = 1024 * 1024;

/** A form of text that is parsed here. JSON stands for JSON with comments too. */
export type ParsedForm = "json" | "toml";

/** What counts in a text, the most of it that is read, and how that is told. */
interface Costly {
  readonly mark: RegExp;
  readonly most: number;
  readonly what: string;
}

/**
 * The keys that can take much memory once JSON is parsed. Bun's engine gives an object with a key below 1000 room
 * for each number up to that key, and half as much again for a next key that is just past it. So 1 MB of
 * `{"999":1}` took 865 MB, and one object with 14 such keys took 1 MB. A key of more than six digits gets no
 * room. Where a comment stands before the colon, the key counts by the start of that. Of 24,000 `package.json`
 * files none had more than one such key. Node.js does not do this, so `commit-msg.cjs` and `setup.cjs` have no
 * such limit.
 */
export const NUMBER_KEYS: Costly = {
  mark: /"(?:\d|\\u003\d){1,6}"[ \t\r\n]*[:/]/g,
  most: 100,
  what: 'keys that are numbers, such as "7", which can take too much memory',
};

/** For whoever keeps what is in several files: those have `NUMBER_KEYS.most` together. */
export const numberKeysIn = (text: string): number => text.match(NUMBER_KEYS.mark)?.length ?? 0;

/**
 * What counts in each form, but for the lists and objects of JSON (`costOfLists`).
 *
 * In TOML a key that is a number takes twice as much, and has no mark of its own. So each number counts that can
 * be one, and with it those that are values. Of 725 files none had more than 81. A table takes more than the dot
 * that is enough to make one, so those count too.
 */
const COSTLY: Readonly<Record<ParsedForm, readonly Costly[]>> = {
  json: [NUMBER_KEYS],
  toml: [
    {
      mark: /(?<![\w-])(?:\d|\\(?:x|u00|U000000)3\d){1,6}(?![\w-])/g,
      most: 500,
      what: "numbers, which can take too much memory as keys",
    },
    {
      mark: /[.[{]/g,
      most: 10_000,
      what: "dots and opening brackets, which can take too much memory",
    },
  ],
};

/**
 * The most lists and objects in a JSON text, as a small one takes many times its text. It is more than the files
 * that a manifest under `MOST_BYTES` can name. Of 44,000 files the most was 3,115.
 */
const MOST_BRACKETS = 50_000;

/**
 * The most that the values of a JSON text may be in lists and objects, all levels added up. Where the toolkit
 * writes the JSON out again, each value has two spaces for each level. So 0.2 MB of values that are 5,000 lists
 * deep took more than 2 GB. The most in a real file was 14,000. A file of 5 MB with as many values as fit has
 * 5,200,000 where they are in one list of an object, and is left to the schema that knows the list.
 */
const MOST_LEVELS = 6_000_000;

/**
 * What JSON has too much of in its lists and objects, or null. A comma or an opening bracket stands for the value
 * after it. What is in quotes takes no more than its length, so it does not count: a manifest can name a lot of
 * files such as `[slug].tsx`.
 */
function costOfLists(json: string): string | null {
  const text = withoutComments(json);
  let brackets = 0;
  let level = 0;
  let levels = 0;
  let isInQuotes = false;
  for (let at = 0; at < text.length; at++) {
    const char = text[at];
    if (isInQuotes) {
      if (char === "\\") at++;
      else if (char === '"') isInQuotes = false;
    } else if (char === '"') isInQuotes = true;
    else if (char === ",") levels += level;
    else if (char === "[" || char === "{") {
      brackets++;
      levels += ++level;
    } else if (char === "]" || char === "}") level--;
    if (brackets > MOST_BRACKETS) {
      return `it has more than ${MOST_BRACKETS} opening brackets, which can take too much memory`;
    }
    if (levels > MOST_LEVELS) {
      return "it has too many values that are deep in lists and objects, which can take too much memory";
    }
  }
  return null;
}

/** Why `text` is not parsed, as a clause that follows the file's name, or null where it can be. */
export function costOf(text: string, form: ParsedForm): string | null {
  for (const { mark, most, what } of COSTLY[form]) {
    let found = 0;
    for (const _ of text.matchAll(mark)) {
      if (++found > most) return `it has more than ${most} ${what}`;
    }
  }
  return form === "json" ? costOfLists(text) : null;
}

const largerThan = (mostBytes: number) => `larger than ${mostBytes / 1024 / 1024} MB`;

/**
 * Why a file with `text` would not be read again with these limits, as a clause that says what it would be, or
 * null. It is for whoever puts together what comes from more than one file, each within the limits.
 */
export function refusalOf(text: string, mostBytes: number, form?: ParsedForm): string | null {
  if (Buffer.byteLength(text) > mostBytes) return `it would be ${largerThan(mostBytes)}`;
  return (form && costOf(text, form)?.replace(/^it has/, "it would have")) ?? null;
}

/** A file that was not read, or not written because it would not be read again. `issue` is why, without its name. */
export class NotPlainFileError extends Error {
  constructor(
    path: string,
    readonly issue: string,
    done: "read" | "written" = "read",
  ) {
    super(printable(`${path} was not ${done}: ${issue}`));
    this.name = "NotPlainFileError";
  }
}

/**
 * The bytes of the file at `path`, or of the one that a link there leads to. A cloned project can have
 * anything under a name. A pipe would keep this waiting, and a device or a huge file would fill the memory.
 * What counts is what is read, because some files of the system tell no size. A folder throws, as reading
 * one does, and so does a path with nothing there. Whoever parses the file gives its `form`, so that one that
 * would fill the memory then is refused here (`costOf`).
 */
export function readPlainFile(path: string, mostBytes = MOST_BYTES, form?: ParsedForm): Buffer {
  const { bytes, isWhole } = readPlainStart(path, mostBytes);
  if (!isWhole) throw new NotPlainFileError(path, `it is ${largerThan(mostBytes)}`);
  // Each mark is ASCII, and in UTF-8 no other character has such a byte.
  const issue = form && costOf(bytes.toString("latin1"), form);
  if (issue) throw new NotPlainFileError(path, issue);
  return bytes;
}

/**
 * The first `mostBytes` of such a file, and whether that is all of it. Whoever parses what it has asks `costOf`
 * first.
 */
export function readPlainStart(
  path: string,
  mostBytes = MOST_BYTES,
): { bytes: Buffer; isWhole: boolean } {
  const entry = statSync(path);
  if (!entry.isFile() && !entry.isDirectory()) {
    throw new NotPlainFileError(path, "it is not a plain file");
  }
  const from = openSync(path, "r");
  try {
    // One byte more than there should be, so that a larger file is known by it.
    let bytes = Buffer.alloc(Math.min(Math.max(entry.size, 64 * 1024), mostBytes) + 1);
    let length = 0;
    for (;;) {
      const read = readSync(from, bytes, length, bytes.length - length, null);
      if (read === 0) return { bytes: bytes.subarray(0, length), isWhole: true };
      length += read;
      if (length > mostBytes) return { bytes: bytes.subarray(0, mostBytes), isWhole: false };
      if (length === bytes.length) {
        bytes = Buffer.concat([bytes], Math.min(bytes.length * 2, mostBytes + 1));
      }
    }
  } finally {
    closeSync(from);
  }
}
