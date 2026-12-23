import { readFile } from "node:fs/promises";
import { createTwoFilesPatch } from "diff";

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
  return createTwoFilesPatch(
    `${targetPath} (local)`,
    `${targetPath} (${stagedLabel})`,
    local,
    staged,
    undefined,
    undefined,
    { context: contextLines, stripTrailingCr: ignoreLineEndings },
  );
}

async function safeRead(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw err;
  }
}
