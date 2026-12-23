import pc from "picocolors";
import type { PackageManagerConfig, ScaffoldResult } from "../schema/scaffold";
import { specKitInstallSpec } from "../speckit/pin";
import { PLUGIN_INSTALL_SCRIPT_PATH } from "./agent-context";
import { detectScriptType } from "./post-install";

/**
 * The command that starts a feature, as the installed integration spells it: Claude
 * skills are `/speckit-specify`, Codex skills are `$speckit-specify`, and every other
 * integration keeps spec-kit's dotted command name.
 */
export function specKitStartCommand(integration: string): string {
  if (integration === "claude") return "/speckit-specify";
  if (integration === "codex") return "$speckit-specify";
  return "/speckit.specify";
}

/**
 * Display the post-scaffold summary to stdout.
 */
export function displaySummary(
  result: ScaffoldResult,
  pm: PackageManagerConfig,
  opts: { hookCommand?: string } = {},
): void {
  if (!result.success) {
    console.error(pc.red(`\nError: ${result.error}`));
    return;
  }

  // A partial result (the summary tests' fixtures) may carry none of these lists.
  const { filesSkipped = [], filesModified = [], filesMerged = [] } = result;
  // Files this run wrote whole: created, or rewritten under --force.
  const written = [...result.filesCreated, ...filesModified];
  const fileCount = result.filesCreated.length;
  const _dirCount = result.dirsCreated.length;
  const duration = (result.durationMs / 1000).toFixed(1);

  console.log("");
  console.log(pc.green(`  Created ${fileCount} files in ./${result.projectName}`));
  console.log(pc.dim(`  Done in ${duration}s`));
  printPathList(`Kept ${existingFiles(filesSkipped.length)} (not overwritten):`, filesSkipped);
  printPathList(`Added missing ignore rules to ${existingFiles(filesMerged.length)}:`, filesMerged);
  printPathList(`Overwrote ${existingFiles(filesModified.length)} (--force):`, filesModified);
  console.log("");
  console.log("  Next steps:");
  console.log(pc.cyan(`    cd ${result.projectName}`));
  console.log(pc.cyan(`    ${pm.install}`));
  // `commitHookSetup`: a root whose install may not run the script that installs the commit hook.
  if (opts.hookCommand) {
    console.log(pc.cyan(`    ${opts.hookCommand}`));
    console.log(pc.dim("      Installs the commit hook. Run it once in each clone."));
  }
  // Before dev, which holds the terminal. A forced rewrite of the script still needs the step.
  if (written.includes(PLUGIN_INSTALL_SCRIPT_PATH)) {
    console.log(pc.cyan(`    bash ${PLUGIN_INSTALL_SCRIPT_PATH}`));
    console.log(
      pc.dim("      Installs this project's Claude Code plugins, for this project only."),
    );
  }
  console.log(pc.cyan(`    ${pm.run} dev`));

  // First-run onboarding nudge (only when this run wrote a first-run skill).
  if (written.some((f) => f.includes("first-run"))) {
    console.log("");
    console.log("  First time here? Ask your agent to run first-run setup");
    console.log("  (Claude Code: /first-run) to configure env vars, connect MCP");
    console.log("  servers, and verify the app boots.");
  }

  // Show spec-kit status
  const specKit = result.postInstall?.specKit;
  const integration = result.postInstall?.specKitIntegration ?? "claude";
  if (result.postInstall?.specifyInitRan) {
    console.log("");
    console.log(
      pc.green(
        `  spec-kit ready. Start a feature from your agent with: ${specKitStartCommand(integration)} <what to build>`,
      ),
    );
    if (specKit) {
      const patched = specKit.overlay.filter(
        (o) => o.outcome === "applied" || o.outcome === "already",
      ).length;
      const failed = specKit.overlay.filter(
        (o) => o.outcome === "anchorMissing" || o.outcome === "verifyFailed",
      ).length;
      if (failed === 0) {
        console.log(
          pc.green(
            `  archive-aware numbering applied (${patched} script(s) patched, spec-kit ${specKit.upstreamRef})`,
          ),
        );
      } else {
        console.log(
          pc.yellow(
            `  archive-aware numbering INCOMPLETE (${failed} of ${specKit.overlay.length} rule(s) failed) — run: outputease speckit verify`,
          ),
        );
      }
      if (specKit.bridgedSkills.length > 0) {
        console.log(
          pc.dim(
            `  bridged ${specKit.bridgedSkills.length} spec-kit skill(s) to .agents/targets/codex/`,
          ),
        );
      }
    }
  } else if (result.postInstall?.errors && result.postInstall.errors.length > 0) {
    console.log("");
    console.log(pc.yellow("  spec-kit setup incomplete. Errors:"));
    for (const err of result.postInstall.errors) {
      // Indent multi-line errors so they're readable in transcripts.
      const indented = err
        .split("\n")
        .map((line) => `    ${pc.dim(line)}`)
        .join("\n");
      console.log(indented);
    }
    console.log("");
    console.log(pc.yellow("  Retry with:"));
    console.log(pc.dim("    outputease speckit init"));
    // Run by hand, specify would go through the link that it was not started for.
    if (!specKit?.linksInTheWay) {
      console.log(pc.yellow("  Or install manually:"));
      console.log(pc.dim(`    uv tool install specify-cli --force --from ${specKitInstallSpec()}`));
      console.log(
        pc.dim(
          `    specify init --integration ${integration} --script ${detectScriptType()} --here`,
        ),
      );
    }
  }

  console.log("");
}

/**
 * Display a dry-run preview: ASCII tree of files that would be generated.
 */
export function displayDryRunSummary(result: ScaffoldResult): void {
  console.log("");
  console.log(pc.yellow("  Dry run — no files written"));
  console.log("");
  console.log(`  ${pc.bold(result.projectName)}/`);
  console.log(formatAsciiTree(result.filesCreated));
  console.log("");

  const fileCount = result.filesCreated.length;
  const dirCount = countDirs(result.filesCreated);
  console.log(pc.dim(`  ${fileCount} files, ${dirCount} directories would be created`));
  const { filesSkipped = [], filesModified = [], filesMerged = [] } = result;
  printPathList(`Would keep ${existingFiles(filesSkipped.length)}:`, filesSkipped);
  printPathList(
    `Would add missing ignore rules to ${existingFiles(filesMerged.length)}:`,
    filesMerged,
  );
  printPathList(`Would overwrite ${existingFiles(filesModified.length)} (--force):`, filesModified);

  const tools = result.stack.tools.map((t) => t.tool);
  const notable = buildStackSummary(tools);
  if (notable.length > 0) {
    console.log("");
    console.log(`  Stack: ${pc.cyan(notable.join(", "))}`);
  }

  if (result.postInstall) {
    console.log(pc.dim("  Would install: uv + spec-kit and run specify init"));
  }

  console.log("");
}

/** "1 existing file" / "N existing files". */
function existingFiles(count: number): string {
  return `${count} existing ${count === 1 ? "file" : "files"}`;
}

/**
 * Print a heading and one indented path per line, after a blank line; nothing when
 * `paths` is empty. The indent sits inside the colour call so the plain text of each
 * line is exactly four spaces and the path.
 */
function printPathList(heading: string, paths: string[]): void {
  if (paths.length === 0) return;
  console.log("");
  console.log(pc.yellow(`  ${heading}`));
  for (const path of paths) {
    console.log(pc.dim(`    ${path}`));
  }
}

/**
 * Format file paths as an ASCII tree view.
 */
export function formatAsciiTree(filePaths: string[]): string {
  const sorted = [...filePaths].sort();
  const lines: string[] = [];

  interface TreeNode {
    children: Map<string, TreeNode>;
  }

  // Build tree structure
  const root: TreeNode = { children: new Map() };
  for (const filePath of sorted) {
    const parts = filePath.split(/[/\\]/);
    let current = root;
    for (const part of parts) {
      if (!current.children.has(part)) {
        current.children.set(part, { children: new Map() });
      }
      current = current.children.get(part)!;
    }
  }

  // Render tree
  function render(node: TreeNode, prefix: string): void {
    const entries = [...node.children.entries()];
    for (let i = 0; i < entries.length; i++) {
      const [name, child] = entries[i]!;
      const isLast = i === entries.length - 1;
      const connector = isLast ? "\u2514\u2500\u2500 " : "\u251C\u2500\u2500 ";
      const childPrefix = isLast ? "    " : "\u2502   ";
      const isDir = child.children.size > 0;
      lines.push(`${prefix}${connector}${isDir ? `${name}/` : name}`);
      if (isDir) {
        render(child, `${prefix}${childPrefix}`);
      }
    }
  }

  render(root, "  ");
  return lines.join("\n");
}

/**
 * Count unique directories from a list of file paths.
 */
function countDirs(filePaths: string[]): number {
  const dirs = new Set<string>();
  for (const filePath of filePaths) {
    const parts = filePath.split(/[/\\]/);
    for (let i = 1; i < parts.length; i++) {
      dirs.add(parts.slice(0, i).join("/"));
    }
  }
  return dirs.size;
}

/**
 * Build a stack summary (list of key tool names) for display in README etc.
 */
export function buildStackSummary(toolNames: string[]): string[] {
  // Filter to notable tools (skip infra/devtime-only tools for the summary)
  const notable = [
    "Next.js",
    "Astro",
    "React",
    "Tailwind CSS",
    "TypeScript",
    "Biome",
    "Bun",
    "Node.js",
    "pnpm",
    "Vitest",
    "Drizzle ORM",
    "Supabase",
    "Neon",
    "BetterAuth",
    "Cloudflare R2",
    "Zod",
    "Tauri",
    "Capacitor",
  ];
  return toolNames.filter((name) => notable.includes(name));
}
