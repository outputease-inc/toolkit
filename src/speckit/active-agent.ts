import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { MOST_CONFIG_BYTES, readPlainFile } from "../plain-file";
import { commandFolders, hasCopilotCommands } from "./links";

const OPTIONS = ".specify/init-options.json";
const REGISTRIES = [".specify/extensions/.registry", ".specify/presets/.registry"];
const optionsSchema = z.record(z.string(), z.unknown());

/**
 * Makes `integration` the agent that the project's settings of spec-kit name, for right before a run of specify
 * for it. The run writes that agent there itself, but only at its end. Before that it puts back the commands of
 * the project's presets, for the agent that the file names until then, or without the file for each agent that
 * it finds. A cloned repository brings the file, and nobody has looked at another agent's folders
 * (`linksInTheWay`). One agent's are in the user's home.
 *
 * Without a preset or an extension there is nothing to put back, and nothing is touched. What it returns undoes it,
 * for a run that failed. Throws where the file cannot be read, since specify could read more in it than this does.
 */
export function setActiveAgent(projectDir: string, integration: string): () => void {
  const path = join(projectDir, OPTIONS);
  if (!REGISTRIES.some((file) => existsSync(join(projectDir, file)))) return () => {};
  const hasSkills =
    commandFolders(integration)[0]?.endsWith("/skills") === true &&
    !(integration === "copilot" && hasCopilotCommands(projectDir));
  const own = { ai: integration, ...(hasSkills ? { ai_skills: true } : {}) };
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(own, null, 2)}\n`, { flag: "wx" });
    return () => rmSync(path, { force: true });
  }
  let had: Buffer;
  let options: z.infer<typeof optionsSchema>;
  try {
    had = readPlainFile(path, MOST_CONFIG_BYTES, "json");
    options = optionsSchema.parse(JSON.parse(had.toString("utf8")));
  } catch {
    throw new Error(
      `${OPTIONS} is not a JSON object that can be read. Correct it, or delete it to get spec-kit's own.`,
    );
  }
  if (options.ai === integration) return () => {};
  const { ai: _agent, ai_skills: _skills, ...rest } = options;
  writeFileSync(path, `${JSON.stringify({ ...rest, ...own }, null, 2)}\n`);
  return () => writeFileSync(path, had);
}
