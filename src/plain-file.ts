import { closeSync, openSync, readSync, statSync } from "node:fs";
import { printable } from "./workflow/printable";

/**
 * The most that is read of a file that a program writes or that grows with the project: 5 MB, for a manifest,
 * a package.json, a lock file, or a file that is compared with a generated one, unless it is only a copy of a
 * file in `.agents/`. A manifest has about 460 bytes for each file, so one of this size would name more than
 * 10,000. Parsing 5 MB took at most 420 MB of memory, but up to 2 GB where a schema had a fault to tell of
 * every entry in a list. So such a list has a maximum too.
 */
export const MOST_BYTES = 5 * 1024 * 1024;

/**
 * The most that is read of a file that people write by hand: 1 MB, for the settings of the workflow, the files
 * that entries are merged into, the datasets, and each part of `.agents/` that is parsed. Claude Code's settings
 * there have `MOST_BYTES`, as the copy of them has. In the toolkit's own repository the largest is a dataset of
 * 207 KB, and in `.agents/` a skill of 34 KB. With a fault in every entry, 1 MB of `.agents/` took at most
 * 510 MB. `commit-msg.cjs` and `setup.cjs`, which cannot import this, read as much.
 */
export const MOST_CONFIG_BYTES = 1024 * 1024;

/** A file that was not read. `issue` is why, without its name. */
export class NotPlainFileError extends Error {
  constructor(
    path: string,
    readonly issue: string,
  ) {
    super(printable(`${path} was not read: ${issue}`));
    this.name = "NotPlainFileError";
  }
}

/**
 * The bytes of the file at `path`, or of the one that a link there leads to. A cloned project can have
 * anything under a name. A pipe would keep this waiting, and a device or a huge file would fill the memory.
 * What counts is what is read, because some files of the system tell no size. A folder throws, as reading
 * one does, and so does a path with nothing there.
 */
export function readPlainFile(path: string, mostBytes = MOST_BYTES): Buffer {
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
      if (read === 0) return bytes.subarray(0, length);
      length += read;
      if (length > mostBytes) {
        throw new NotPlainFileError(path, `it is larger than ${mostBytes / 1024 / 1024} MB`);
      }
      if (length === bytes.length) {
        bytes = Buffer.concat([bytes], Math.min(bytes.length * 2, mostBytes + 1));
      }
    }
  } finally {
    closeSync(from);
  }
}
