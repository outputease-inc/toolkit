import type { PackageManagerName } from "../schema/scaffold";

/**
 * The one version-floor table. The deps builder, the packageManager field,
 * the template tokens and the monorepo package.json template all read it.
 * `stackTools` names the dev-stacks rows each package belongs to.
 */
export interface PackageFloor {
  readonly range: string;
  readonly stackTools: readonly string[];
}

export const PACKAGE_FLOORS = {
  // The first one that knows both settings in a new project's next.config.ts.
  next: { range: "^16.4.0", stackTools: ["Next.js"] },
  react: { range: "^19.0.0", stackTools: ["React"] },
  "react-dom": { range: "^19.0.0", stackTools: ["React"] },
  "@types/react": { range: "^19.0.0", stackTools: ["React"] },
  "@types/react-dom": { range: "^19.0.0", stackTools: ["React"] },
  tailwindcss: { range: "^4.0.0", stackTools: ["Tailwind CSS"] },
  "@tailwindcss/postcss": { range: "^4.0.0", stackTools: ["Tailwind CSS"] },
  // The one that this repository's tests run. A Biome that does not know a setting in a new project's
  // biome.json checks nothing.
  "@biomejs/biome": { range: "^2.4.12", stackTools: ["Biome"] },
  typescript: { range: "^6.0.0", stackTools: ["TypeScript"] },
  astro: { range: "^7.0.0", stackTools: ["Astro"] },
  "@astrojs/check": { range: "^0.9.0", stackTools: ["Astro"] },
  "@tailwindcss/vite": { range: "^4.0.0", stackTools: ["Tailwind CSS"] },
  "@capacitor/core": { range: "^8.6.0", stackTools: ["Capacitor"] },
  "@capacitor/cli": { range: "^8.6.0", stackTools: ["Capacitor"] },
  "@capacitor/android": { range: "^8.6.0", stackTools: ["Capacitor"] },
  "@capacitor/ios": { range: "^8.6.0", stackTools: ["Capacitor"] },
  vite: { range: "^8.0.0", stackTools: ["Vite"] },
  "@vitejs/plugin-react": { range: "^6.0.0", stackTools: ["Vite"] },
  vitest: { range: "^5.0.0", stackTools: ["Vitest"] },
  "@tauri-apps/api": { range: "^2.0.0", stackTools: ["@tauri-apps/api", "Tauri"] },
  "@tauri-apps/cli": { range: "^2.0.0", stackTools: ["Tauri CLI"] },
  commander: { range: "^15.0.0", stackTools: ["commander"] },
  "@types/bun": { range: "^1.0.0", stackTools: ["Bun"] },
  // A project on Bun can have these types too. `RUNTIME_TOOLS` says which one runs on Node.js.
  "@types/node": { range: "^24.0.0", stackTools: [] },
  "@commitlint/cli": { range: "^21.0.0", stackTools: ["commitlint"] },
  "@commitlint/config-conventional": { range: "^21.0.0", stackTools: ["commitlint"] },
  "simple-git-hooks": { range: "^2.11.0", stackTools: ["simple-git-hooks"] },
  turbo: { range: "^2.0.0", stackTools: ["Turborepo"] },
  "@supabase/supabase-js": {
    range: "^2.120.0",
    stackTools: ["Supabase", "Supabase Storage", "Supabase Realtime", "Supabase pgvector"],
  },
  "@supabase/ssr": { range: "^0.12.0", stackTools: ["Supabase Auth"] },
  "@neondatabase/serverless": { range: "^1.2.0", stackTools: ["Neon"] },
  "better-auth": { range: "^1.7.0", stackTools: ["Better Auth"] },
} as const satisfies Record<string, PackageFloor>;

export type FlooredPackage = keyof typeof PACKAGE_FLOORS;

/**
 * The dev-stacks rows a package manager brings with it: the runtime, and the
 * installer and test runner when they are the same tool (Bun). No package in
 * package.json names them, so the installed set adds them by package manager.
 */
export const RUNTIME_TOOLS: Readonly<Record<PackageManagerName, readonly string[]>> = {
  bun: ["Bun", "Bun install", "Bun test"],
  pnpm: ["Node.js", "pnpm"],
  npm: ["Node.js"],
  yarn: ["Node.js"],
};

/**
 * Which floored package states a stack tool's version, so a consumer can print
 * "Next.js 16" from the floor instead of restating the number.
 */
export const CHIP_VERSION_SOURCE = {
  "Next.js": "next",
  React: "react",
  "Tailwind CSS": "tailwindcss",
  TypeScript: "typescript",
  Astro: "astro",
  Capacitor: "@capacitor/core",
  Tauri: "@tauri-apps/api",
  Vite: "vite",
  Vitest: "vitest",
  Biome: "@biomejs/biome",
  commander: "commander",
} as const satisfies Record<string, FlooredPackage>;

function isFlooredPackage(name: string): name is FlooredPackage {
  return Object.hasOwn(PACKAGE_FLOORS, name);
}

/**
 * The dev-stacks names a scaffold actually installs: each floored package's
 * `stackTools`, plus the package manager's `RUNTIME_TOOLS`. A package with no
 * floor (the toolkit itself) names no row. Sorted and unique.
 */
export function installedStackTools(pkgNames: Iterable<string>, pm: PackageManagerName): string[] {
  const tools = new Set<string>(RUNTIME_TOOLS[pm]);
  for (const name of pkgNames) {
    if (isFlooredPackage(name)) for (const tool of PACKAGE_FLOORS[name].stackTools) tools.add(tool);
  }
  return [...tools].sort();
}

export function floorRange(pkg: FlooredPackage): string {
  return PACKAGE_FLOORS[pkg].range;
}

export function floorMajor(pkg: FlooredPackage): number {
  const m = /^\^(\d+)\./.exec(floorRange(pkg));
  if (!m?.[1]) throw new Error(`Floor for ${pkg} is not a caret range: ${floorRange(pkg)}`);
  return Number(m[1]);
}

export const FLOOR_RANGES: Readonly<Record<FlooredPackage, string>> = Object.fromEntries(
  Object.entries(PACKAGE_FLOORS).map(([pkg, f]) => [pkg, f.range]),
) as Record<FlooredPackage, string>;

export const PACKAGE_MANAGER_VERSIONS: Readonly<Record<PackageManagerName, string>> = {
  bun: "1.4.5",
  npm: "12.2.3",
  yarn: "4.19.0",
  pnpm: "12.23.0",
};

/** The Node.js major that a scaffold's CI runs on, and the oldest one that `init` asks for. */
export const NODE_CI_VERSION = "24";

export const CI_ACTIONS = {
  checkout: "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
  cache: "actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0",
  setupNode: "actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0",
  setupBun: "oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0",
  pnpmSetup: "pnpm/action-setup@73e46992e05b19abd31f2f3c20e0e7370d762115 # v6.1.1",
  releasePlease:
    "googleapis/release-please-action@45996ed1f6d02564a971a2fa1b5860e934307cf7 # v5.0.0",
} as const;
