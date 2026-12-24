import { readFile } from "node:fs/promises";
import { createTwoFilesPatch } from "diff";
import { isText } from "../workflow/merge/target";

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

/** What the two files have that differs, or their sizes where one of them is no text. */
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
  if (!isText(local) || !isText(staged)) {
    return `${targetPath} is not a text file, so there is no diff to show. It has ${local.length} bytes here, and ${staged.length} in the ${stagedLabel}.`;
  }
  return createTwoFilesPatch(
    `${targetPath} (local)`,
    `${targetPath} (${stagedLabel})`,
    local.toString("utf8"),
    staged.toString("utf8"),
    undefined,
    undefined,
    { context: contextLines, stripTrailingCr: ignoreLineEndings },
  );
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
