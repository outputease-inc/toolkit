/**
 * Top-level keys of a toolkit-written JSON file that belong to the user, by project path.
 *
 * A Claude-only project's printed plugin script installs at project scope, and
 * `claude plugin install --scope project` writes `enabledPlugins` and
 * `extraKnownMarketplaces` into `.claude/settings.json`, a file the toolkit baselines.
 * Those keys are the user's: the baseline and the local comparison leave them out, so
 * running the script is not a local edit, and a write carries their local values over,
 * so a refresh or an overwrite never drops the plugins teammates were told to commit.
 */
export const USER_OWNED_JSON_KEYS: Readonly<Record<string, readonly string[]>> = {
  ".claude/settings.json": ["enabledPlugins", "extraKnownMarketplaces"],
};

/** Whether `relativePath` names a file with user-owned keys. */
export function hasUserOwnedKeys(relativePath: string): boolean {
  return Object.hasOwn(USER_OWNED_JSON_KEYS, relativePath);
}

/**
 * The bytes the baseline hashes and the diff compares. For a file with user-owned keys
 * that parses as a JSON object: that object without them, with its keys sorted at every
 * depth, so neither those keys nor key order or layout counts as a change. Any other file,
 * or JSON that does not parse, compares as its own bytes.
 */
export function comparableContent(relativePath: string, data: string | Buffer): Buffer {
  const object = hasUserOwnedKeys(relativePath) ? parseObject(data) : undefined;
  if (!object) return typeof data === "string" ? Buffer.from(data) : data;
  const owned = new Set(USER_OWNED_JSON_KEYS[relativePath]);
  const rest = Object.fromEntries(Object.entries(object).filter(([key]) => !owned.has(key)));
  return Buffer.from(`${JSON.stringify(sortKeys(rest), null, 2)}\n`);
}

/**
 * The rendered content to write over the local file: for a file with user-owned keys, the
 * render with the local values of those keys set on it. The render as is when the local
 * file holds none of them, or when either side does not parse as a JSON object.
 */
export function withLocalOwnedKeys(
  relativePath: string,
  rendered: string | Buffer,
  local: Buffer | undefined,
): string | Buffer {
  if (!hasUserOwnedKeys(relativePath) || local === undefined) return rendered;
  const mine = parseObject(local);
  const theirs = parseObject(rendered);
  if (!mine || !theirs) return rendered;
  const carried = (USER_OWNED_JSON_KEYS[relativePath] ?? []).filter((key) =>
    Object.hasOwn(mine, key),
  );
  if (carried.length === 0) return rendered;
  const merged: Record<string, unknown> = { ...theirs };
  for (const key of carried) merged[key] = mine[key];
  return `${JSON.stringify(merged, null, 2)}\n`;
}

function parseObject(data: string | Buffer): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(data.toString());
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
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
