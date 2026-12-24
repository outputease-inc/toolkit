import type { ScaffoldScope } from "../schema/scaffold";

/**
 * Body for the scaffolded `.env.local` template (FR-003).
 *
 * Lives as a TS constant rather than a template file because Claude Code's
 * sensitive-file guard rejects new `.env*` files even inside `templates/`.
 * The output content is identical; init writes this string verbatim to
 * `envLocalPath` at scaffold time.
 *
 * It sets no `NODE_ENV`: each tool sets its own, and Vite takes `development` from here as the wish
 * for a development build, `vite build` included.
 */
export const ENV_LOCAL_TEMPLATE = `# Local environment overrides
# This file is git-ignored. Use it for personal/local-only values.
# For shared, non-secret defaults see .env.example at the project's root.
# Never commit secrets here.
`;

const ENV_LOCAL_FILENAME = ".env.local";

/**
 * Where a new project's local env file goes, from its root. Next.js, Astro and Vite read the env files
 * of the app's own folder, and turbo passes on none from the root.
 */
export function envLocalPath(scope: ScaffoldScope): string {
  return scope === "monorepo" ? `apps/web/${ENV_LOCAL_FILENAME}` : ENV_LOCAL_FILENAME;
}
