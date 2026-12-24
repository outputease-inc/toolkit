import { resolve } from "node:path";
import type { ProjectType } from "../../marker/schema";
import type { detectWorkspace } from "../../scaffold/workspace";
import type { ScaffoldScope } from "../../schema/scaffold";
import { BACKEND_QUESTION, RUNTIME_QUESTION } from "../../tree/additive-routes";
import type { AdditiveRouteConfig } from "../../tree/schema";

/**
 * Whether a platform asks the backend question. A `--backend` value means something only
 * where it does; elsewhere init warns and ignores it (no routes, no SDKs, no MCP server).
 */
export function backendChoiceApplies(platformKey: string): boolean {
  return BACKEND_QUESTION.applicablePlatforms.has(platformKey);
}

/**
 * Resolve additive route configs from user choices and leaf platform.
 */
export function resolveAdditiveRoutes(
  platformKey: string,
  runtimeChoice?: string,
  backendChoice?: string,
): AdditiveRouteConfig[] {
  const configs: AdditiveRouteConfig[] = [];

  if (runtimeChoice && runtimeChoice !== "bun") {
    if (RUNTIME_QUESTION.applicablePlatforms.has(platformKey)) {
      const opt = RUNTIME_QUESTION.options.find((o) => o.value === runtimeChoice);
      if (opt?.config) configs.push(opt.config);
    }
  }

  if (backendChoice && backendChoice !== "none") {
    if (backendChoiceApplies(platformKey)) {
      const opt = BACKEND_QUESTION.options.find((o) => o.value === backendChoice);
      if (opt?.config) configs.push(opt.config);
    }
  }

  return configs;
}

/**
 * Map a leaf's `platformKey` to the `.outputease` marker `projectType`.
 * The marker enum is broader than `platformKey` — tooling splits into cli/library.
 */
export function resolveMarkerProjectType(platformKey: string, leafId?: string): ProjectType {
  switch (platformKey) {
    case "webApp":
      return "web-app";
    case "contentSite":
      return "content-site";
    case "mobileApp":
      return "mobile-app";
    case "desktopApp":
      return "desktop-app";
    case "tooling":
      return leafId === "bun-cli" ? "cli" : "library";
    default:
      return "library";
  }
}

/** Whether a scope puts the project into a workspace that is there already. */
export const isMemberScope = (scope: ScaffoldScope | undefined): boolean =>
  scope === "workspace-app" || scope === "workspace-package";

/**
 * Resolve the uv / spec-kit post-install defaults for a scope.
 * A workspace member does not nest its own spec-kit (it lives at the workspace
 * root), so workspace scopes default both off unless a flag asks for them.
 * spec-kit needs uv, so `--speckit` pulls uv in and `--no-uv` always wins. Nothing else
 * needs it, so `--no-speckit` leaves uv out too, and so does a spec-kit that init keeps
 * (`keepsSpecKit`), unless `--uv` asks for it by name.
 */
export function postInstallDefaults(
  scope: ScaffoldScope | undefined,
  flags: { uv?: boolean; speckit?: boolean },
  isKept = false,
): { uv: boolean; specKit: boolean } {
  const specKit = flags.uv !== false && (flags.speckit ?? !isMemberScope(scope));
  return { uv: flags.uv ?? (specKit && !isKept), specKit };
}

/**
 * Resolve target directory based on scope and workspace info.
 * Workspace scopes place output into the detected apps/ or packages/ dir.
 */
export function resolveTargetDir(
  cwd: string,
  name: string,
  scope: ScaffoldScope | undefined,
  ws: ReturnType<typeof detectWorkspace>,
): string {
  if (scope === "workspace-app" && ws.detected) {
    return resolve(cwd, ws.appsDir ?? "apps", name);
  }
  if (scope === "workspace-package" && ws.detected) {
    return resolve(cwd, ws.packagesDir ?? "packages", name);
  }
  return resolve(cwd, name);
}
