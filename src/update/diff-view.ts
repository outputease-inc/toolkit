import { readFile } from "node:fs/promises";
import { createTwoFilesPatch } from "diff";
import { isText } from "../workflow/merge/target";
import { printable } from "../workflow/printable";

export type DiffViewOptions = {
  targetPath: string;
  localPath: string;
  stagedPath: string;
  /** What the staged side is, in its header: the toolkit template it was rendered from. */
  stagedLabel?: string;
  contextLines?: number;
  /** As in `computeDiff`. Without it, a file checked out with CRLF differs in every line. */
  ignoreLineEndings?: boolean;
};

/**
 * How long the search for the differences may take. No other code runs meanwhile, so where `update` handles
 * Ctrl+C itself, that waits too. The time grows with the square of their number: about 2 seconds for 2,000
 * changed lines, minutes for 20,000.
 */
const MOST_MILLISECONDS = 3000;

/** What the two files have that differs, or their sizes where one is no text or too much of them differs. */
export async function renderDiff(opts: DiffViewOptions): Promise<string> {
  const {
    targetPath,
    localPath,
    stagedPath,
    stagedLabel = "toolkit template",
    contextLines = 3,
    ignoreLineEndings = false,
  } = opts;
  const [local, staged] = await Promise.all([safeRead(localPath), safeRead(stagedPath)]);
  // The caller takes the text apart at its line breaks, and a name can have one.
  const name = printable(targetPath);
  const sizes = `It has ${local.length} bytes here, and ${staged.length} in the ${stagedLabel}.`;
  if (!isText(local) || !isText(staged)) {
    return `${name} is not a text file, so there is no diff to show. ${sizes}`;
  }
  const patch = createTwoFilesPatch(
    `${targetPath} (local)`,
    `${targetPath} (${stagedLabel})`,
    local.toString("utf8"),
    staged.toString("utf8"),
    undefined,
    undefined,
    { context: contextLines, stripTrailingCr: ignoreLineEndings, timeout: MOST_MILLISECONDS },
  );
  return patch ?? `${name} has too many differences to show. ${sizes}`;
}

async function safeRead(path: string): Promise<Buffer> {
  try {
    return await readFile(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return Buffer.alloc(0);
    }
    throw err;
  }
}
