#!/usr/bin/env node
/**
 * PostToolUse hook (Edit, Write): what follows an edit, in one process.
 *
 *   note    add the file to this session's ledger, for the typecheck at the end of the turn;
 *   format  run the project's own Biome on it;
 *   barrel  in a monorepo, warn about an import that skips a package's barrel.
 *
 * The edit is done by now, so nothing here can refuse it. Each step runs on its own, and one that
 * fails says nothing, except once that Windows cannot start Biome. The note comes first: it is quick,
 * and it must survive a slow formatter.
 *
 * Exit codes:
 *   0 = always
 */

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const MAX_INPUT = 1024 * 1024; // 1 MB: a whole-file Write exceeds 10 KB on the wire
const PROJECT_DIR = process.env.CLAUDE_PROJECT_DIR || process.cwd();
const EDITS_DIR = path.join(PROJECT_DIR, ".claude", ".last-edits");

// >>> ledger: shared by after-edit.js, which notes the edits, and batch-typecheck.js, which reads them
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// One ledger per session id (a subagent's tool calls carry its parent's id), so one session never
// checks or drops another's edits. An id that fails SESSION_ID_RE is never turned into a path: it
// falls back to default.txt, and so does no id at all.
function editsPath(sessionId) {
  const id = typeof sessionId === "string" && SESSION_ID_RE.test(sessionId) ? sessionId : "default";
  return path.join(EDITS_DIR, `${id}.txt`);
}

// A repository can hold a link where the ledgers go: in place of their folder, of the one above it, or
// of a file whose name it can guess. What is behind it is somebody else's, to be neither written, read
// nor deleted.
function hasLedgerFolder() {
  try {
    return fs.lstatSync(EDITS_DIR).isDirectory() && isInProject(EDITS_DIR);
  } catch {
    return false;
  }
}

function isInProject(folder) {
  const inside = path.relative(identity(PROJECT_DIR), identity(folder));
  return inside.split(path.sep)[0] !== ".." && !path.isAbsolute(inside);
}

/** Whether `file` is a file and no link. `ifMissing` is the answer where nothing has the name. */
function isPlain(file, ifMissing = false) {
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? ifMissing;
}

// A link can still come in after that look. Where the system has O_NOFOLLOW, no such link is opened.
const { O_APPEND, O_CREAT, O_NOFOLLOW = 0, O_RDONLY, O_TRUNC, O_WRONLY } = fs.constants;

/** The text of a file beside the ledgers, or null where there is no plain one. */
function readPlain(file) {
  return isPlain(file) ? fs.readFileSync(file, { encoding: "utf8", flag: O_RDONLY | O_NOFOLLOW }) : null;
}

/** Writes such a file, or none where something else has its name. */
function writePlain(file, text, { append = false } = {}) {
  if (!isPlain(file, true)) return;
  const flag = O_WRONLY | O_CREAT | O_NOFOLLOW | (append ? O_APPEND : O_TRUNC);
  fs.writeFileSync(file, text, { flag });
}
// <<< ledger

// >>> capped: kept the same in each hook that reads a manifest or a package.json
/** The most that is read of such a file. The `outputease` command has the same limit. */
const MOST_BYTES = 5 * 1024 * 1024;

/** A file that was not read to its end. The message is its path, and why. */
class NotReadError extends Error {}

/**
 * The text of the file at `file`, or of the one that a link there leads to. A cloned project can have
 * anything under a name: a huge file takes longer than a hook has, a device fills the memory, and a pipe
 * keeps this waiting. What counts is what is read, because some files of the system tell no size.
 */
function readCapped(file) {
  const entry = fs.statSync(file);
  // A folder throws further down, as reading one does.
  if (!entry.isFile() && !entry.isDirectory()) throw new NotReadError(`${file} is not a plain file`);
  const from = fs.openSync(file, "r");
  try {
    // One byte more than there should be, so that a larger file is known by it.
    let bytes = Buffer.alloc(Math.min(Math.max(entry.size, 64 * 1024), MOST_BYTES) + 1);
    let length = 0;
    for (let read = 1; read > 0 && length <= MOST_BYTES; length += read) {
      if (length === bytes.length) bytes = Buffer.concat([bytes], Math.min(length * 2, MOST_BYTES + 1));
      read = fs.readSync(from, bytes, length, bytes.length - length, null);
    }
    if (length > MOST_BYTES) throw new NotReadError(`${file} is larger than ${MOST_BYTES / 1024 / 1024} MB`);
    return bytes.toString("utf8", 0, length);
  } finally {
    fs.closeSync(from);
  }
}
// <<< capped

// >>> checkout: shared by after-edit.js and batch-typecheck.js
// Where programs run: without links, and otherwise as the session spells it.
function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

// To compare only: the operating system's own answer. On Windows it also settles the case of a drive
// letter and a short name, so two spellings of one folder are equal. But for a mapped drive it is the
// network path, which cmd.exe cannot start in, and on some RAM disks there is none.
function identity(p) {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return real(p);
  }
}

/** What follows `prefix` in the first line that has it. A file that is not read to its end has none. */
function readLine(file, prefix) {
  try {
    const line = readCapped(file).split("\n").find((l) => l.startsWith(prefix));
    return line ? line.slice(prefix.length).trim() : null;
  } catch {
    return null;
  }
}

/** The package.json in `folder`. One that cannot be read, or that is not read to its end, says nothing. */
function readPackageJson(folder) {
  try {
    return JSON.parse(readCapped(path.join(folder, "package.json"))) ?? {};
  } catch {
    return {};
  }
}

// The shared git directory of a checkout, from its .git entry: the directory itself for
// a main checkout, or the commondir of the gitdir a linked worktree's .git file names.
function commonGitDir(root) {
  const dotGit = path.join(root, ".git");
  let stat;
  try {
    stat = fs.statSync(dotGit);
  } catch {
    return null;
  }
  if (stat.isDirectory()) return identity(dotGit);
  const gitdir = readLine(dotGit, "gitdir:");
  const resolved = gitdir && identity(path.resolve(root, gitdir));
  if (!resolved) return null;
  const common = readLine(path.join(resolved, "commondir"), "");
  return common ? identity(path.resolve(resolved, common)) : resolved;
}

// A hook runs programs from the checkout that holds an edited file. Only the project checkout
// itself, or a linked worktree of the same repository (its .git file and the repository's
// worktrees/<name>/gitdir point at each other), is trusted.
function isTrusted(root) {
  const resolved = identity(root);
  if (!resolved) return false;
  if (resolved === identity(PROJECT_DIR)) return true;
  const common = commonGitDir(PROJECT_DIR);
  if (!common) return false;
  if (path.basename(common) === ".git" && identity(path.dirname(common)) === resolved) return true;
  const gitdir = readLine(path.join(resolved, ".git"), "gitdir:");
  const entry = gitdir && identity(path.resolve(resolved, gitdir));
  if (!entry || identity(path.dirname(entry)) !== path.join(common, "worktrees")) return false;
  const back = readLine(path.join(entry, "gitdir"), "");
  return back !== null && identity(path.dirname(path.resolve(entry, back))) === resolved;
}

// The folders whose programs may run on a file in `folder`: that one and those above it, up to the
// project's own or to the root of the worktree that holds it, which comes last. Null for a folder
// outside both, by its real path, and for one in another repository inside the project.
function foldersUp(folder) {
  const project = identity(PROJECT_DIR);
  let dir = real(folder);
  if (!project || !dir) return null;
  const folders = [];
  for (;;) {
    folders.push(dir);
    if (identity(dir) === project) return folders;
    if (fs.existsSync(path.join(dir, ".git"))) return isTrusted(dir) ? folders : null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
// <<< checkout

// >>> steps: shared by the after-edit.js of Claude Code and of Codex
/** The file by its real path, and the folders whose programs may run on it, the top one last. Or null. */
function locate(filePath) {
  const file = real(filePath);
  const folders = file && foldersUp(path.dirname(file));
  return folders && { file, folders };
}

function note(filePath, sessionId) {
  // Before the folder is made too, which could be behind a link.
  const above = path.dirname(EDITS_DIR);
  if (fs.existsSync(above) && !isInProject(above)) return;
  fs.mkdirSync(EDITS_DIR, { recursive: true });
  if (!hasLedgerFolder()) return;
  // `outputease update` ships hooks but not .gitignore, so the folder ignores itself:
  // a project whose .gitignore predates it never sees the ledgers as untracked.
  try {
    // "wx" writes a new file or none, also where a link that leads nowhere has the name.
    fs.writeFileSync(path.join(EDITS_DIR, ".gitignore"), "*\n", { flag: "wx" });
  } catch {
    // It is there.
  }
  writePlain(editsPath(sessionId), `${path.resolve(filePath)}\n`, { append: true });
}

// What Biome formats. In .astro, .vue and .svelte files that is the code part. Markdown stays out,
// because nobody expects their prose rewritten on save, and HTML does, because Biome refuses it
// unless the project turns that on.
const BIOME_EXTENSIONS = new Set([
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".json",
  ".jsonc",
  ".css",
  ".graphql",
  ".gql",
  ".astro",
  ".vue",
  ".svelte",
]);

// How Windows ends a program that lacks one of its libraries. Bun passes on the last 8 bits alone,
// and Biome itself never ends with that number.
const LIBRARY_MISSING = 0xc0000135;
const isLibraryMissing = (status) =>
  status >>> 0 === LIBRARY_MISSING ||
  (process.versions.bun !== undefined && status === (LIBRARY_MISSING & 0xff));

/** Once for each ledger: what to tell the agent about a Biome that cannot start, or null. */
function cannotStart(sessionId) {
  const told = editsPath(sessionId).replace(/\.txt$/, "-biome.reported");
  if (hasLedgerFolder()) {
    if (isPlain(told)) return null;
    writePlain(told, "");
  }
  return (
    "WARNING: files are not formatted after an edit, because Windows cannot start Biome: a system library " +
    "is missing, most likely Microsoft's Visual C++ runtime. The project's own lint and format commands " +
    "fail for the same reason. Tell the user to install it once: " +
    `winget install Microsoft.VCRedist.2015+.${process.arch}`
  );
}

/** Formats a file. Gives what to tell the agent, or null, as for a file that Biome refuses. */
function format(filePath, sessionId) {
  if (!BIOME_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return null;
  const place = locate(filePath);
  if (!place) return null;
  // The installed one, or none: bunx and npx would fetch a Biome that the project never asked for.
  // It is a Node.js script, so it needs no package manager to start.
  const biome = place.folders
    .map((folder) => path.join(folder, "node_modules", "@biomejs", "biome", "bin", "biome"))
    .find((file) => fs.existsSync(file));
  if (!biome) return null;
  try {
    // `format`, not `check`: for one file `check` still builds the module graph of the whole workspace.
    execFileSync(process.execPath, [biome, "format", "--write", place.file], {
      cwd: place.folders.at(-1),
      stdio: "ignore",
      timeout: 10000,
    });
  } catch (error) {
    if (isLibraryMissing(error.status)) return cannotStart(sessionId);
  }
  return null;
}

// A path into a packages/ folder skips the barrel whatever the workspace's scope is.
const RELATIVE_PACKAGES_RE = /(?:\.\.\/)+packages\//;

// Files whose lines can be imports
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

/** Whether `folder` is the root of a monorepo, by what the package managers go by. */
function holdsWorkspaces(folder) {
  const { workspaces } = readPackageJson(folder);
  const globs = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  if (Array.isArray(globs) && globs.length > 0) return true;
  // The file alone is no proof: a single pnpm project keeps its settings in it.
  return readLine(path.join(folder, "pnpm-workspace.yaml"), "packages:") !== null;
}

// A scope that npm allows: only characters that a URL takes as they are, and few enough that the "/" and one
// more fit into the 214 of a whole name.
const SCOPE_RE = /^@[\w.~!*'()-]{1,211}(?=\/)/;

/**
 * The scope of the workspace's packages, such as "@myorg", from the nearest package that has one. It goes
 * into what the agent is told, and a cloned project can have any text there. So one that npm does not allow
 * is none.
 */
function scopeOf(folders) {
  for (const folder of folders) {
    const { name } = readPackageJson(folder);
    const scope = typeof name === "string" && SCOPE_RE.exec(name)?.[0];
    if (scope) return scope;
  }
  return null;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The path in an import: after `from`, `import`, `import(` or `require(`, also on a later line
const IMPORT_PATH_RE = /\b(?:from\s*|import\s*(?:\(\s*)?|require\s*\(\s*)(["'`])([^"'`\n]+)\1/g;

/** Each path that `text` imports, and the line it stands on. A line that is a comment does not count. */
function importedPaths(text) {
  const lines = text.split("\n");
  const found = [];
  let line = 1;
  let counted = 0;
  for (const match of text.matchAll(IMPORT_PATH_RE)) {
    const end = match.index + match[0].length;
    line += text.slice(counted, end).split("\n").length - 1;
    counted = end;
    if (!/^\s*(?:\/\/|\/?\*)/.test(lines[line - 1])) found.push({ imported: match[2], line });
  }
  return found;
}

/** What to tell the agent about the imports in the text it wrote into a file, or null. */
function barrelWarning(filePath, written) {
  if (!written || typeof written !== "string") return null;
  if (!SOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return null;
  const folders = locate(filePath)?.folders ?? [];
  if (!folders.some(holdsWorkspaces)) return null;

  // Without such a scope no import is known to name a package of the workspace: only relative paths count.
  const scope = scopeOf(folders);
  const deepImportRe = scope ? new RegExp(`${escapeRegExp(scope)}/([^/]+)/src/`) : null;
  const violations = [];
  for (const { imported, line } of importedPaths(written)) {
    const pkg = deepImportRe && imported.match(deepImportRe)?.[1];
    if (pkg) {
      violations.push(
        `Line ${line}: Deep import into ${scope}/${pkg} internals. ` +
          `Use the barrel export from "${scope}/${pkg}" instead.`,
      );
    }
    if (RELATIVE_PACKAGES_RE.test(imported)) {
      violations.push(
        `Line ${line}: Relative path traversal into packages/ directory. ` +
          `Use the ${scope ? `${scope}/*` : "package"} scope import instead.`,
      );
    }
  }
  if (violations.length === 0) return null;
  return (
    "WARNING: Barrel export bypass detected in the code just written:\n" +
    violations.join("\n") +
    "\n\nThis monorepo uses strict barrel exports. Import from the package scope " +
    (scope ? `(e.g., "${scope}/ui") ` : "") +
    "or declared sub-path exports (e.g., a package's exported `/client` entry), " +
    "never from internal src/ paths. Please fix these imports."
  );
}
// <<< steps

let data = "";
const STDIN_TIMEOUT = setTimeout(() => process.exit(0), 4000);

process.stdin.on("error", () => process.exit(0));
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  data += chunk;
  if (data.length > MAX_INPUT) process.exit(0);
});

process.stdin.on("end", () => {
  clearTimeout(STDIN_TIMEOUT);
  let input;
  try {
    input = JSON.parse(data);
  } catch {
    return;
  }
  // A Write carries the whole text as `content`, an Edit what it put in as `new_string`.
  const { file_path: filePath, content, new_string: inserted } = input?.tool_input ?? {};
  if (!filePath || typeof filePath !== "string") return;
  const steps = [
    () => note(filePath, input.session_id),
    () => format(filePath, input.session_id),
    () => barrelWarning(filePath, content || inserted),
  ];
  const warnings = [];
  for (const step of steps) {
    try {
      warnings.push(step());
    } catch {
      // Best-effort: the next lint, typecheck or build still finds what this missed.
    }
  }
  const additionalContext = warnings.filter(Boolean).join("\n\n");
  if (additionalContext === "") return;
  const hookSpecificOutput = { hookEventName: "PostToolUse", additionalContext };
  process.stdout.write(JSON.stringify({ hookSpecificOutput }));
});
