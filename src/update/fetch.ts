/**
 * Canonical published package name. Single source of truth so the scaffold
 * dependency builder (`getAutomationDeps`) names the package this CLI ships as.
 */
const TOOLKIT_PACKAGE_NAME = "@outputease/toolkit";

/**
 * npm registry metadata for the toolkit's `latest` dist-tag. A constant: the only network
 * read left is this best-effort version check, and nothing can redirect it.
 */
const METADATA_URL = "https://registry.npmjs.org/@outputease/toolkit/latest";

/**
 * Minimal fetch shape needed for `fetchLatestVersion` DI — only the call signature,
 * not the full `typeof fetch` (which carries `preconnect` etc. that test
 * stubs don't need to satisfy).
 */
export type FetchFn = (url: string | URL, init?: RequestInit) => Promise<Response>;

export class FetchError extends Error {
  readonly kind: "network" | "http";
  constructor(message: string, kind: "network" | "http") {
    super(message);
    this.kind = kind;
    this.name = "FetchError";
  }
}

/**
 * Fetch only the latest published version (one metadata GET, bounded at 10 s).
 * `outputease upgrade` uses it to decide whether the installed binary is stale, and
 * `outputease update` to say a newer toolkit is published.
 */
export async function fetchLatestVersion(
  metadataUrl: string = METADATA_URL,
  fetchImpl: FetchFn = fetch,
): Promise<{ version: string }> {
  let response: Response;
  try {
    response = await fetchImpl(metadataUrl, {
      redirect: "follow",
      headers: { accept: "application/json", "user-agent": "outputease-toolkit-update" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new FetchError(
      `Network error fetching ${metadataUrl}: ${(err as Error).message}`,
      "network",
    );
  }

  if (!response.ok) {
    throw new FetchError(`HTTP ${response.status} fetching ${metadataUrl}`, "http");
  }

  let meta: { version?: unknown };
  try {
    meta = (await response.json()) as { version?: unknown };
  } catch (err) {
    throw new FetchError(
      `Malformed registry metadata at ${metadataUrl}: ${(err as Error).message}`,
      "http",
    );
  }

  if (typeof meta?.version !== "string" || meta.version === "") {
    throw new FetchError(`Registry metadata at ${metadataUrl} has no version`, "http");
  }
  return { version: meta.version };
}

export { METADATA_URL, TOOLKIT_PACKAGE_NAME };
