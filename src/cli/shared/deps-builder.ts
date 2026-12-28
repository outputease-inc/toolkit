import { floorRange } from "../../scaffold/versions";
import type { PackageManagerName, ScaffoldScope } from "../../schema/scaffold";
import { TOOLKIT_PACKAGE_NAME } from "../../update/fetch";

interface FrameworkDeps {
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
}

/**
 * Framework-specific runtime + dev dependencies for new scaffolds, plus the test
 * runner the package manager's `test` script calls: `bun test` on bun (typed by
 * `@types/bun`), `vitest run` elsewhere (vitest, `@types/node`, and vite when the
 * framework does not already install it, since Vitest's `vite` peer is not optional).
 * Pure mapping — no side effects, no I/O.
 */
export function getFrameworkDeps(framework: string, pm: PackageManagerName): FrameworkDeps {
  const deps = frameworkOwnDeps(framework);
  const devDependencies = { ...deps.devDependencies };
  if (pm === "bun") {
    devDependencies["@types/bun"] = floorRange("@types/bun");
    // Next.js looks for these from the app's folder, and without them starts npm to install them. In
    // a workspace Bun links only what the app names, not the copy that `@types/bun` brings along.
    if (framework === "next.js") devDependencies["@types/node"] = floorRange("@types/node");
  } else {
    devDependencies.vitest = floorRange("vitest");
    devDependencies["@types/node"] = floorRange("@types/node");
    if (!("vite" in devDependencies) && !("vite" in deps.dependencies)) {
      devDependencies.vite = floorRange("vite");
    }
  }
  return { dependencies: deps.dependencies, devDependencies };
}

function frameworkOwnDeps(framework: string): FrameworkDeps {
  switch (framework) {
    case "next.js":
      return {
        dependencies: {
          next: floorRange("next"),
          react: floorRange("react"),
          "react-dom": floorRange("react-dom"),
        },
        devDependencies: {
          "@biomejs/biome": floorRange("@biomejs/biome"),
          "@tailwindcss/postcss": floorRange("@tailwindcss/postcss"),
          "@types/react": floorRange("@types/react"),
          "@types/react-dom": floorRange("@types/react-dom"),
          tailwindcss: floorRange("tailwindcss"),
          typescript: floorRange("typescript"),
        },
      };
    case "astro":
      return {
        dependencies: {
          astro: floorRange("astro"),
          "@tailwindcss/vite": floorRange("@tailwindcss/vite"),
          tailwindcss: floorRange("tailwindcss"),
        },
        devDependencies: {
          "@astrojs/check": floorRange("@astrojs/check"),
          "@biomejs/biome": floorRange("@biomejs/biome"),
          typescript: floorRange("typescript"),
        },
      };
    case "capacitor":
      return {
        dependencies: {
          react: floorRange("react"),
          "react-dom": floorRange("react-dom"),
          "@capacitor/core": floorRange("@capacitor/core"),
          "@capacitor/android": floorRange("@capacitor/android"),
          "@capacitor/ios": floorRange("@capacitor/ios"),
        },
        devDependencies: {
          "@capacitor/cli": floorRange("@capacitor/cli"),
          "@biomejs/biome": floorRange("@biomejs/biome"),
          "@types/react": floorRange("@types/react"),
          "@types/react-dom": floorRange("@types/react-dom"),
          typescript: floorRange("typescript"),
          vite: floorRange("vite"),
          "@vitejs/plugin-react": floorRange("@vitejs/plugin-react"),
          "@tailwindcss/vite": floorRange("@tailwindcss/vite"),
          tailwindcss: floorRange("tailwindcss"),
        },
      };
    case "tauri":
      return {
        dependencies: {
          react: floorRange("react"),
          "react-dom": floorRange("react-dom"),
          "@tauri-apps/api": floorRange("@tauri-apps/api"),
        },
        devDependencies: {
          "@biomejs/biome": floorRange("@biomejs/biome"),
          "@types/react": floorRange("@types/react"),
          "@types/react-dom": floorRange("@types/react-dom"),
          typescript: floorRange("typescript"),
          vite: floorRange("vite"),
          "@vitejs/plugin-react": floorRange("@vitejs/plugin-react"),
          "@tauri-apps/cli": floorRange("@tauri-apps/cli"),
          "@tailwindcss/vite": floorRange("@tailwindcss/vite"),
          tailwindcss: floorRange("tailwindcss"),
        },
      };
    case "bun-cli":
      return {
        dependencies: {
          commander: floorRange("commander"),
        },
        devDependencies: {
          "@biomejs/biome": floorRange("@biomejs/biome"),
          "@types/bun": floorRange("@types/bun"),
          typescript: floorRange("typescript"),
        },
      };
    case "library":
      return {
        dependencies: {},
        devDependencies: {
          "@biomejs/biome": floorRange("@biomejs/biome"),
          typescript: floorRange("typescript"),
        },
      };
    default:
      return { dependencies: {}, devDependencies: {} };
  }
}

/**
 * Automation tooling deps installed for standalone + monorepo scopes only.
 * @param toolkitVersion - the running CLI version, so scaffolds pin the toolkit
 *   that produced them instead of a stale hardcoded floor.
 */
export function getAutomationDeps(toolkitVersion: string): Record<string, string> {
  return {
    "@commitlint/cli": floorRange("@commitlint/cli"),
    "@commitlint/config-conventional": floorRange("@commitlint/config-conventional"),
    [TOOLKIT_PACKAGE_NAME]: `^${toolkitVersion}`,
    "simple-git-hooks": floorRange("simple-git-hooks"),
  };
}

/**
 * The runtime SDKs a backend variant claims, so its rows in the resolved stack are
 * packages the project has: Supabase gets its client and the SSR auth helpers,
 * standalone gets the Neon driver and Better Auth. No backend, or an unknown one, adds none.
 */
export function getBackendDeps(backend: string | undefined): Record<string, string> {
  switch (backend) {
    case "supabase":
      return {
        "@supabase/supabase-js": floorRange("@supabase/supabase-js"),
        "@supabase/ssr": floorRange("@supabase/ssr"),
      };
    case "standalone":
      return {
        "@neondatabase/serverless": floorRange("@neondatabase/serverless"),
        "better-auth": floorRange("better-auth"),
      };
    default:
      return {};
  }
}

/**
 * Everything a scaffold writes into package.json: the framework's packages and test
 * runner, the backend's SDKs, and the automation tooling on the scopes that own a
 * repository root (standalone and monorepo). Init and update both read this.
 */
export function getScaffoldDeps(input: {
  framework: string;
  pm: PackageManagerName;
  backend?: string;
  scope: ScaffoldScope;
  toolkitVersion: string;
}): FrameworkDeps {
  const framework = getFrameworkDeps(input.framework, input.pm);
  const dependencies = { ...framework.dependencies, ...getBackendDeps(input.backend) };
  const devDependencies = { ...framework.devDependencies };
  if (input.scope === "standalone" || input.scope === "monorepo") {
    Object.assign(devDependencies, getAutomationDeps(input.toolkitVersion));
  }
  return { dependencies, devDependencies };
}
