import { isDeepStrictEqual } from "node:util";
import { costOf, MOST_BYTES, NotPlainFileError, refusalOf } from "../plain-file";

/**
 * Keys of JSON files that belong to the user, by project path. A key inside another one has a dot before
 * its name: `permissions.allow`.
 */
export type OwnedKeys = Readonly<Record<string, readonly string[]>>;

const CLAUDE_SETTINGS = ".claude/settings.json";

/**
 * The keys that `claude plugin install --scope project` writes into `.claude/settings.json`, as the
 * printed plugin script of a Claude-only project does. In a project with `.agents/` the file is
 * generated, and its source there can state such a key itself. Which ones are the user's is then for
 * `ownedKeysBeside` to say.
 */
const PLUGIN_KEYS: readonly string[] = ["enabledPlugins", "extraKnownMarketplaces"];

/**
 * The keys of a file that the toolkit renders and baselines that belong to the user, by project path.
 * The baseline and the local comparison leave them out, so a change there is no local edit, and a write
 * carries what the project has there over, so a refresh or an overwrite never changes it. That is the
 * plugins that teammates were told to commit, and what Claude Code may run without asking: a new project
 * starts with the toolkit's list, and no update gives an agent more than the project does.
 */
export const USER_OWNED_JSON_KEYS: OwnedKeys = {
  [CLAUDE_SETTINGS]: [...PLUGIN_KEYS, "permissions.allow"],
  ".agents/targets/claude/settings.json": ["permissions.allow"],
};

/** What `USER_OWNED_JSON_KEYS` had up to toolkit 0.6. The records of those hash the files without these. */
export const OWNED_KEYS_BEFORE_0_7: OwnedKeys = { [CLAUDE_SETTINGS]: PLUGIN_KEYS };

/**
 * The user's keys in files that are generated from `.agents/`: a key that the source states
 * belongs to the source, and one that it does not state to the user. A file whose source states
 * them all has no entry, and neither has one that is not JSON, so each is compared as its bytes.
 */
export function ownedKeysBeside(
  files: readonly { path: string; content: string | Buffer }[],
): OwnedKeys {
  const owned: Record<string, readonly string[]> = {};
  for (const { path, content } of files) {
    const stated = path === CLAUDE_SETTINGS ? parseObject(path, content) : undefined;
    if (!stated) continue;
    const keys = PLUGIN_KEYS.filter((key) => !Object.hasOwn(stated, key));
    if (keys.length > 0) owned[path] = keys;
  }
  return owned;
}

/** Whether `relativePath` names a file with user-owned keys. */
export function hasUserOwnedKeys(
  relativePath: string,
  owned: OwnedKeys = USER_OWNED_JSON_KEYS,
): boolean {
  return Object.hasOwn(owned, relativePath);
}

/**
 * The bytes the baseline hashes and the diff compares. For a file with user-owned keys
 * that parses as a JSON object: that object without them, with its keys sorted at every
 * depth, so neither those keys nor key order or layout counts as a change. Any other file,
 * or JSON that does not parse, compares as its own bytes.
 */
export function comparableContent(
  relativePath: string,
  data: string | Buffer,
  owned: OwnedKeys = USER_OWNED_JSON_KEYS,
): Buffer {
  const object = hasUserOwnedKeys(relativePath, owned)
    ? parseObject(relativePath, data)
    : undefined;
  if (!object) return typeof data === "string" ? Buffer.from(data) : data;
  const rest = (owned[relativePath] ?? []).reduce(
    (left, key) => withValueAt(left, key.split("."), undefined),
    object,
  );
  return Buffer.from(`${JSON.stringify(sortKeys(rest), null, 2)}\n`);
}

/**
 * The rendered content to write over the local file: for a file with user-owned keys, the
 * render with those keys as the local file has them, and without one that it does not have. The render
 * as is when both have the same in them, or when either side does not parse as a JSON object. Throws where
 * the two together would not be read again.
 */
export function withLocalOwnedKeys(
  relativePath: string,
  rendered: string | Buffer,
  local: Buffer | undefined,
  owned: OwnedKeys = USER_OWNED_JSON_KEYS,
): string | Buffer {
  if (!hasUserOwnedKeys(relativePath, owned) || local === undefined) return rendered;
  const mine = parseObject(relativePath, local);
  const theirs = parseObject(relativePath, rendered);
  if (!mine || !theirs) return rendered;
  const merged = (owned[relativePath] ?? [])
    .map((key) => key.split("."))
    .reduce((all, path) => withValueAt(all, path, valueAt(mine, path)), theirs);
  if (isDeepStrictEqual(merged, theirs)) return rendered;
  const text = `${JSON.stringify(merged, null, 2)}\n`;
  const issue = refusalOf(text, MOST_BYTES, "json");
  if (issue === null) return text;
  const why = `with your own settings kept there, ${issue}`;
  throw new NotPlainFileError(relativePath, why, "written");
}

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;
}

/** The object in `data`, or undefined where it has none. Throws where it takes too much to parse. */
function parseObject(relativePath: string, data: string | Buffer): JsonObject | undefined {
  const text = data.toString();
  const issue = costOf(text, "json");
  if (issue) throw new NotPlainFileError(relativePath, issue);
  try {
    return asObject(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The value at a key, or at one inside it. Undefined where there is none, which no JSON value is. */
function valueAt(object: JsonObject, [key = "", ...inner]: readonly string[]): unknown {
  const value = Object.hasOwn(object, key) ? object[key] : undefined;
  if (inner.length === 0) return value;
  const next = asObject(value);
  return next && valueAt(next, inner);
}

/** `object` with this value there, in the place of the one before. Undefined takes the key out. */
function withValueAt(
  object: JsonObject,
  [key = "", ...inner]: readonly string[],
  value: unknown,
): JsonObject {
  const at = Object.hasOwn(object, key) ? asObject(object[key]) : undefined;
  if (inner.length > 0 && value === undefined && at === undefined) return object;
  const next = inner.length > 0 ? withValueAt(at ?? {}, inner, value) : value;
  if (next !== undefined) return { ...object, [key]: next };
  const { [key]: _, ...rest } = object;
  return rest;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== "object" || value === null) return value;
  const object = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, sortKeys(object[key])]),
  );
}
