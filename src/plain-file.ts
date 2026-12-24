import { closeSync, openSync, readSync, statSync } from "node:fs";
import { printable } from "./workflow/printable";

/** The most that is read of a manifest, a settings file or a package.json, and many times what any has. */
export const MOST_BYTES = 5 * 1024 * 1024;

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
