/**
 * What the toolkit writes into a workflow project, as text (data-model §3 and §4; research R6, R8).
 *
 * Three exports, one per kind of ownership:
 *
 * - `renderWorkflowFiles`: the toolkit's own files. `outputease update` refreshes them.
 * - `renderWorkflowStarterFiles`: written only when absent, and the user's from then on.
 * - `renderWorkflowMergeEntries`: the toolkit's entries in files the project may already have. It
 *   is the one source of those entries: the merge modules and `update` hold no list of their own.
 *
 * Nothing here reads or writes the project. Templates come from `templates/workflow/`; a file that
 * already ships to app scaffolds is read from where it lives (the payload, by way of the allow
 * list), never copied into that folder. So is the Git Workflow section, which both kinds of
 * project have word for word.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Eta } from "eta";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import { opencodeCommandText } from "../agents/emitters/commands-md";
import { parseFrontmatterFields, splitFrontmatter } from "../agents/source";
import { needsCommandFile, neutralSkillFrontmatterSchema } from "../agents/source-schemas";
import { neutralSkill } from "../scaffold/agent-seed";
import type { RenderedFile } from "../scaffold/renderer";
import { PAYLOAD_DIRNAME, SCAFFOLDING_ROOT, TEMPLATES_ROOT } from "../templates-root";
import {
  type WorkflowAgent,
  type WorkflowPayloadFile,
  workflowAgentSchema,
  workflowPayloadFiles,
  workflowSkills,
} from "./allow-list";
import { specKitAgent, type WorkflowEntry } from "./record";

/** The part of the `.outputease` record that decides what is rendered (data-model §1). */
export interface WorkflowRenderRecord {
  readonly workflow: {
    readonly agentTargets: readonly WorkflowAgent[];
    readonly specKit: Pick<WorkflowEntry["specKit"], "enabled" | "installedBy" | "primary">;
    readonly kept: readonly string[];
  };
}

const WORKFLOW_ROOT = join(TEMPLATES_ROOT, "workflow");

const etaIn = (views: string) =>
  new Eta({ views, autoEscape: false, varName: "it", defaultExtension: ".eta" });

const eta = etaIn(WORKFLOW_ROOT);
const scaffoldingEta = etaIn(SCAFFOLDING_ROOT);

/*
 * The templates, relative to `templates/workflow/`. Each is named, so one missing from a broken
 * package fails the run instead of leaving its file out. `render.test.ts` fails on a template that
 * is in none of these lists.
 */
const RULES_TEMPLATE = "outputease-workflow/workflow-rules.md.eta";
/** The rules' Git Workflow section, relative to `templates/scaffolding/`. */
const GIT_WORKFLOW_PARTIAL = "partials/git-workflow.eta";
const FILE_TEMPLATES = [
  "claude/hooks/protect-sensitive.cjs",
  "codex/hooks/load-workflow-rules.cjs",
  "opencode/plugin/guards.js",
  "outputease-workflow/commit-msg.cjs",
  "outputease-workflow/secret-scan.cjs",
  "outputease-workflow/setup.cjs",
  RULES_TEMPLATE,
] as const;
const STARTER_TEMPLATES = [
  "outputease-workflow/config.json",
  "root/HANDOFF.md.eta",
  "root/TODO.md.eta",
] as const;

/** Where a template's file goes: `claude/x` to `.claude/x`, and `root/x` to the project's top. */
function projectPath(template: string): string {
  const path = template.replace(/\.eta$/, "");
  return path.startsWith("root/") ? path.slice("root/".length) : `.${path}`;
}

/** Whether the record's agents get a template: one in an agent's folder is that agent's only. */
function isFor(record: WorkflowRenderRecord, template: string): boolean {
  const agent = workflowAgentSchema.safeParse(template.split("/")[0]);
  return !agent.success || record.workflow.agentTargets.includes(agent.data);
}

/** A template's text for this record: an `.eta` file rendered, any other as it is. */
function templateText(record: WorkflowRenderRecord, template: string): string {
  if (!template.endsWith(".eta")) return readFileSync(join(WORKFLOW_ROOT, template), "utf8");
  const { enabled } = record.workflow.specKit;
  return eta.render(template, {
    specKit: enabled,
    // Also while it is still to come, or its install failed: the text is then right already, and an
    // install that works later changes no file.
    specKitPrimary: specKitAgent(record.workflow),
    skills: workflowSkills({ specKit: enabled }),
    gitWorkflow: scaffoldingEta.render(GIT_WORKFLOW_PARTIAL, { specKit: enabled }),
  });
}

function fromTemplates(record: WorkflowRenderRecord, templates: readonly string[]): RenderedFile[] {
  return templates
    .filter((template) => isFor(record, template))
    .map((template) => ({
      relativePath: projectPath(template),
      content: templateText(record, template),
    }));
}

/**
 * One payload file in the project. Most are written as they are, speckit-archive's own copy for
 * `.agents/skills/` included. Any other skill there is Claude Code's, so it takes its neutral form
 * and brings the files derived from its text: Codex's explicit-only policy, and OpenCode's command
 * when the skill takes arguments or only the user may start it.
 */
function fromPayload(record: WorkflowRenderRecord, file: WorkflowPayloadFile): RenderedFile[] {
  const text = readFileSync(join(TEMPLATES_ROOT, PAYLOAD_DIRNAME, file.payloadFile), "utf8");
  const name = /^claude\/skills\/([^/]+)\/SKILL\.md$/.exec(file.payloadFile)?.[1];
  if (name === undefined || !file.projectPath.startsWith(".agents/")) {
    return [{ relativePath: file.projectPath, content: text }];
  }

  const skill = neutralSkill(text);
  const files: RenderedFile[] = [{ relativePath: file.projectPath, content: skill.text }];
  if (skill.codexPolicy !== null) {
    files.push({
      relativePath: `.agents/skills/${name}/agents/openai.yaml`,
      content: skill.codexPolicy,
    });
  }
  const { rawFrontmatter, body } = splitFrontmatter(skill.text);
  const frontmatter = neutralSkillFrontmatterSchema.parse(parseFrontmatterFields(rawFrontmatter));
  if (needsCommandFile(frontmatter) && record.workflow.agentTargets.includes("opencode")) {
    files.push({
      relativePath: `.opencode/commands/${name}.md`,
      content: opencodeCommandText(frontmatter.description, body),
    });
  }
  return files;
}

/**
 * Whether `path` is one the user already had: a kept path itself, or in a kept folder (`x/`). OpenCode's
 * command for a skill goes with the skill, or it would run in the place of the user's own.
 */
export function isKept(path: string, kept: readonly string[]): boolean {
  const command = /^\.opencode\/commands\/(.+)\.md$/.exec(path)?.[1];
  const paths = command === undefined ? [path] : [path, `.agents/skills/${command}/SKILL.md`];
  return kept.some((entry) =>
    paths.some((one) => (entry.endsWith("/") ? one.startsWith(entry) : one === entry)),
  );
}

/**
 * The files the toolkit owns in this project, in path order: data-model §3's create rows for the
 * record's agents and spec-kit state, without the paths in `kept`. For the full set, which is
 * what decides whether a `kept` entry is still needed, pass a record whose `kept` is empty.
 *
 * `_version` is the installed toolkit's version, in the place `buildScaffoldPlan` takes it. No
 * workflow file carries it, so a release that changes no template changes no project file.
 */
export function renderWorkflowFiles(
  record: WorkflowRenderRecord,
  _version: string,
): RenderedFile[] {
  const { agentTargets: agents, specKit, kept } = record.workflow;
  const files = [
    ...fromTemplates(record, FILE_TEMPLATES),
    ...workflowPayloadFiles({ agents, specKit: specKit.enabled }).flatMap((file) =>
      fromPayload(record, file),
    ),
  ];
  if (agents.includes("claude")) {
    // Claude Code loads its rules folder, so it gets a second copy there, byte for byte.
    files.push({
      relativePath: ".claude/rules/outputease-workflow.md",
      content: templateText(record, RULES_TEMPLATE),
    });
  }
  return files
    .filter((file) => !isKept(file.relativePath, kept))
    .sort((a, b) => (a.relativePath < b.relativePath ? -1 : 1));
}

/**
 * The files a project gets only when it has none, and that no later run touches: the workflow
 * config, `HANDOFF.md` and `TODO.md`. The same for every agent set.
 */
export function renderWorkflowStarterFiles(record: WorkflowRenderRecord): RenderedFile[] {
  return fromTemplates(record, STARTER_TEMPLATES);
}

/** One hook as `.claude/settings.json` and `.codex/hooks.json` spell it. */
const hookSchema = z.strictObject({
  type: z.literal("command"),
  command: z.string(),
  /** Claude Code then starts `command` itself, with these. Without them a shell reads `command`. */
  args: z.array(z.string()).optional(),
  commandWindows: z.string().optional(),
  /** Claude Code then refuses the call when the hook cannot start. */
  onFailure: z.literal("block").optional(),
  timeout: z.number(),
  statusMessage: z.string(),
});

export type WorkflowHook = z.infer<typeof hookSchema>;

/**
 * What tells a hook from another one, whoever wrote it: its command, and what that is given. Null for a
 * value with no command.
 */
export function hookIdentity(hook: unknown): string | null {
  const { command, args } = Object(hook) as { command?: unknown; args?: unknown };
  if (typeof command !== "string") return null;
  return [command, ...(Array.isArray(args) ? args : [])].join(" ");
}

const hookGroupsSchema = z.array(
  z.strictObject({ matcher: z.string().optional(), hooks: z.array(hookSchema) }),
);

/*
 * The merge templates' shapes. They are strict: a key added to a template that no entry below
 * carries fails here, where it would otherwise be left out of every project in silence.
 */
const claudeSettingsSchema = z.strictObject({
  permissions: z.strictObject({ ask: z.array(z.string()), deny: z.array(z.string()) }),
  hooks: z.strictObject({ PreToolUse: hookGroupsSchema }),
});
const codexHooksSchema = z.strictObject({
  hooks: z.strictObject({ PreToolUse: hookGroupsSchema, SessionStart: hookGroupsSchema }),
});
const opencodeConfigSchema = z.strictObject({
  $schema: z.string(),
  instructions: z.array(z.string()),
  permission: z.strictObject({ bash: z.record(z.string(), z.literal("ask")) }),
});
const codexConfigSchema = z.strictObject({ approvals_reviewer: z.literal("user") });

/** What every entry has. `id` is `<section>=<value>`, the form the record keeps (data-model §4). */
interface EntryBase<Section extends string> {
  readonly id: string;
  readonly section: Section;
  /** The rule, what the hook starts, the `instructions` path, or the `permission.bash` key. */
  readonly value: string;
}

export type WorkflowPermissionEntry = EntryBase<"permissions.ask" | "permissions.deny">;

export interface WorkflowHookEntry extends EntryBase<"hooks.PreToolUse" | "hooks.SessionStart"> {
  /** The matcher of the hook's group. No key when the group has none, and it must not get one. */
  readonly matcher?: string;
  /** The whole hook object, which replaces the one that starts the same on a refresh. */
  readonly hook: WorkflowHook;
}

export type WorkflowInstructionsEntry = EntryBase<"instructions">;

export interface WorkflowShellAskEntry extends EntryBase<"permission.bash"> {
  readonly action: "ask";
}

/** A setting at the top of a TOML file: its section is the key. */
export interface WorkflowSettingEntry extends EntryBase<"approvals_reviewer"> {
  /** The whole text that sets it, with the comments that say what it is for. */
  readonly lines: string;
}

export type WorkflowMergeEntry =
  | WorkflowPermissionEntry
  | WorkflowHookEntry
  | WorkflowInstructionsEntry
  | WorkflowShellAskEntry
  | WorkflowSettingEntry;

/** The toolkit's part of one file the project may already have. */
export interface WorkflowMergeFile {
  readonly path:
    | ".claude/settings.json"
    | ".codex/hooks.json"
    | ".codex/config.toml"
    | ".opencode/opencode.json";
  /** In the order a new file lists them. */
  readonly entries: readonly WorkflowMergeEntry[];
  /**
   * What a file the toolkit creates starts with, before the entries. It is not an entry: it is
   * never recorded, and never added to a file that exists.
   */
  readonly skeleton: Readonly<Record<string, string>>;
  /** The ids of the hooks whose file is not in the project, which a merge then does not start. */
  readonly cannotStart?: readonly string[];
}

function entry<Section extends string>(section: Section, value: string): EntryBase<Section> {
  return { id: `${section}=${value}`, section, value };
}

/** One entry per hook, each with its group's matcher. */
function hookEntries(
  section: WorkflowHookEntry["section"],
  groups: z.infer<typeof hookGroupsSchema>,
): WorkflowHookEntry[] {
  return groups.flatMap(({ matcher, hooks }) =>
    hooks.map((hook) => ({
      ...entry(section, hookIdentity(hook) ?? ""),
      ...(matcher === undefined ? {} : { matcher }),
      hook,
    })),
  );
}

/** Each agent's merge files, read from their templates in `templates/workflow/`. */
const MERGE_FILES: Record<WorkflowAgent, (record: WorkflowRenderRecord) => WorkflowMergeFile[]> = {
  claude: (record) => {
    const { permissions, hooks } = claudeSettingsSchema.parse(
      JSON.parse(templateText(record, "claude/settings.json.eta")),
    );
    return [
      {
        path: ".claude/settings.json",
        entries: [
          ...permissions.ask.map((rule) => entry("permissions.ask", rule)),
          ...permissions.deny.map((rule) => entry("permissions.deny", rule)),
          ...hookEntries("hooks.PreToolUse", hooks.PreToolUse),
        ],
        skeleton: {},
      },
    ];
  },
  codex: (record) => {
    const { hooks } = codexHooksSchema.parse(JSON.parse(templateText(record, "codex/hooks.json")));
    const lines = templateText(record, "codex/config.toml");
    const { approvals_reviewer: reviewer } = codexConfigSchema.parse(parseToml(lines));
    return [
      {
        path: ".codex/hooks.json",
        entries: [
          ...hookEntries("hooks.PreToolUse", hooks.PreToolUse),
          ...hookEntries("hooks.SessionStart", hooks.SessionStart),
        ],
        skeleton: {},
      },
      {
        path: ".codex/config.toml",
        entries: [{ ...entry("approvals_reviewer", reviewer), lines }],
        skeleton: {},
      },
    ];
  },
  opencode: (record) => {
    const { $schema, instructions, permission } = opencodeConfigSchema.parse(
      JSON.parse(templateText(record, "opencode/opencode.json")),
    );
    return [
      {
        path: ".opencode/opencode.json",
        // Sections of their own: the asks are left out where the user's permissions decide (L28).
        entries: [
          ...instructions.map((path) => entry("instructions", path)),
          ...Object.entries(permission.bash).map(([key, action]) => ({
            ...entry("permission.bash", key),
            action,
          })),
        ],
        // OpenCode writes this line into a config file that lacks it, on its first run there.
        skeleton: { $schema },
      },
    ];
  },
};

/**
 * The ids of the entries that a release put into the user's files and that the toolkit has no more. Only
 * these are ever taken out of a file: the record is a file of the project, and a pull request can add an
 * entry of the user's own to it. An entry that leaves its template comes here, and stays here.
 */
export const RETIRED_ENTRIES: readonly string[] = [];

/**
 * The entries that a release put into the user's files with another id, by that id: what they are called
 * now. Such a hook starts the same guard in another way, so it is changed where it stands, and one that
 * the user took out stays out. With the old id retired and a new one shipped, that one would come back.
 */
export const RENAMED_ENTRIES: Readonly<Record<string, string>> = Object.fromEntries(
  // Toolkit 0.6.2 and 0.6.3 had these two as lines for a shell.
  ["protect-sensitive.cjs", "protect-sensitive-bash.cjs"].map((file) => [
    `hooks.PreToolUse=node "$CLAUDE_PROJECT_DIR/.claude/hooks/${file}"`,
    `hooks.PreToolUse=node \${CLAUDE_PROJECT_DIR}/.claude/hooks/${file}`,
  ]),
);

/**
 * The matchers that a hook had in earlier releases, by the id it has now. Of two groups with the hook, the one
 * with such a matcher is the toolkit's, and the other is the user's.
 */
export const OLDER_MATCHERS: Readonly<Record<string, readonly string[]>> = {
  "hooks.PreToolUse=node ${CLAUDE_PROJECT_DIR}/.claude/hooks/protect-sensitive.cjs": [
    "Edit|Write|Read",
  ],
};

/** The id that an entry has now, by any that it had. */
export const currentId = (id: string): string =>
  Object.hasOwn(RENAMED_ENTRIES, id) ? (RENAMED_ENTRIES[id] as string) : id;

/** The toolkit's entries for each merged file, a file only when its agent is chosen. */
export function renderWorkflowMergeEntries(record: WorkflowRenderRecord): WorkflowMergeFile[] {
  return workflowAgentSchema.options
    .filter((agent) => record.workflow.agentTargets.includes(agent))
    .flatMap((agent) => MERGE_FILES[agent](record));
}
