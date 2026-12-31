import { z } from "zod";
import { agentTargetIdSchema, emitterFamilySchema } from "../schema/agent-targets";
import { printable } from "../workflow/printable";

/**
 * Zod schemas for the neutral source layer (spec 008, data-model.md §2-§5).
 *
 * The neutral source is hand-edited Markdown + JSON under `.agents/`; every
 * frontmatter block is parsed then validated here. Unknown keys are rejected —
 * vendor-tolerant leniency applies to generated OUTPUTS, not to the source.
 */

/**
 * The most entries of a list in the source, and many times what any project has. Zod counts them before it
 * looks at one (from 4.6.6 on, where `.max` comes right after the list). Without a maximum, a file of 1 MB
 * with a fault in every entry took seconds, and up to 640 MB of memory.
 */
const MOST_ENTRIES = 10_000;
const TOO_MANY = `has more than ${MOST_ENTRIES} entries`;

const membersOf = (value: unknown): unknown[] =>
  typeof value === "object" && value !== null ? Object.values(value) : [];
const sizeOf = (value: unknown): number =>
  Array.isArray(value) ? value.length : membersOf(value).length;

/**
 * A list of `entry`, which has lists of its own. What is in those counts too, before any is looked at: a
 * maximum for each would let a file have as many faults as before, in many short ones.
 */
const listOfEntries = <T extends z.ZodType>(entry: T) =>
  z
    .array(z.unknown())
    .refine((entries) => {
      let count = entries.length;
      if (count > MOST_ENTRIES) return false;
      for (const field of entries.flatMap(membersOf)) count += 1 + sizeOf(field);
      return count <= MOST_ENTRIES;
    }, TOO_MANY)
    .pipe(z.array(entry));

// ---------------------------------------------------------------------------
// §2 InstructionBlock
// ---------------------------------------------------------------------------

/** scope: core (→ AGENTS.md + every surface) | a target id (→ that surface only). */
export const blockScopeSchema = z.enum(["core", ...agentTargetIdSchema.options]);

/**
 * Authored serialization for `paths` is the INLINE array and nothing else.
 * `parseFrontmatterFields` (`source.ts:94`) reads only `^key:` lines and skips
 * indented continuations; `parseScalar` (`:81`) knows `[a, b]`, `true`/`false`,
 * `|`/`>` blocks and bare scalars. A YAML block sequence therefore arrives as
 * the empty string — hence the explicit message, so that mistake fails with a
 * pointer to the fix rather than a bare "expected array, received string".
 * Precedent for the inline form: `targets: [claude]` in `.agents/skills/`.
 */
const INLINE_PATHS_HINT =
  'must be an inline array, as in paths: ["a/**", "b/**"]. A YAML block sequence parses to the empty string and scopes nothing.';

export const instructionBlockFrontmatterSchema = z.strictObject({
  scope: blockScopeSchema,
  title: z.string().min(1),
  // Distinguished SPECKIT block: opaque passthrough spec-kit keeps rewriting.
  speckit: z.boolean().optional(),
  /** US7: path-scoped block — deferred to `.claude/rules/` on the claude surface. */
  paths: z
    .array(z.string().min(1, "a path glob must be non-empty"), {
      error: (iss) => (iss.code === "invalid_type" ? INLINE_PATHS_HINT : undefined),
    })
    .max(MOST_ENTRIES, TOO_MANY)
    .min(1, "must list at least one glob. Omit the key for an always-loaded block")
    .optional(),
});

/** order.json — filenames in assembly order; loader asserts each listed exactly once. */
export const instructionOrderSchema = z.array(z.string().min(1)).max(MOST_ENTRIES, TOO_MANY);

// ---------------------------------------------------------------------------
// §3 NeutralSkill
// ---------------------------------------------------------------------------

export const skillArgsSchema = z.enum(["substituted", "free-text", "none"]);

const TEXT_OR_LIST_HINT =
  'must be text or one list in brackets. Text with more brackets needs quotes, as in "[file] [format]"';

/** Claude Code takes both. Nothing here goes by the value, and each agent gets the line as it is written. */
const textOrListSchema = z
  .union([z.string(), z.array(z.string())], { error: TEXT_OR_LIST_HINT })
  // The flat parser takes `[file] [format]` for a list with one item. It is no YAML, and where Claude Code
  // makes do with it, OpenCode leaves out the whole skill.
  .refine((value) => typeof value === "string" || !value.some((item) => /\]\s*\[/.test(item)), {
    error: TEXT_OR_LIST_HINT,
  });

export const neutralSkillFrontmatterSchema = z.strictObject({
  name: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "name must be lowercase kebab-case"),
  description: z.string().min(1).max(1024),
  "allowed-tools": textOrListSchema.optional(),
  "disable-model-invocation": z.boolean().optional(),
  "argument-hint": textOrListSchema.optional(),
  targets: z.array(agentTargetIdSchema).max(MOST_ENTRIES, TOO_MANY).optional(),
  args: skillArgsSchema.optional(),
  // Nothing here goes by these four. They are in many skills from elsewhere, and are passed on as written.
  license: z.string().optional(),
  compatibility: z.string().optional(),
  "user-invocable": z.boolean().optional(),
  /** Any value, because the flat parser reads a nested map as the empty string. */
  metadata: z.unknown().optional(),
});

/**
 * Whether a skill gets a command file where an agent has such files. One with arguments needs a place that
 * they go to, and one that the model may not start needs a way to be typed.
 */
export function needsCommandFile(
  frontmatter: Pick<
    z.infer<typeof neutralSkillFrontmatterSchema>,
    "args" | "disable-model-invocation"
  >,
): boolean {
  return frontmatter.args === "substituted" || frontmatter["disable-model-invocation"] === true;
}

/** A skill's Codex policy, read from its `agents/openai.yaml` (`parseCodexPolicy`). */
const codexSkillPolicySchema = z.strictObject({
  allowImplicitInvocation: z.boolean(),
});

/**
 * Full skill validation: frontmatter + body + directory name (+ Codex policy, when present).
 * - dirName must equal frontmatter.name
 * - a literal `$ARGUMENTS` in the body requires `args: substituted`
 * - `disable-model-invocation: true` requires an explicit-only Codex policy, because Codex
 *   reads no frontmatter switch. The rule runs one way: an explicit-only policy on a
 *   model-invocable skill is allowed.
 */
export const neutralSkillSchema = z
  .strictObject({
    frontmatter: neutralSkillFrontmatterSchema,
    body: z.string(),
    dirName: z.string(),
    codexPolicy: codexSkillPolicySchema.optional(),
  })
  .superRefine((skill, ctx) => {
    if (skill.dirName !== skill.frontmatter.name) {
      ctx.addIssue({
        code: "custom",
        path: ["dirName"],
        message: `skill directory "${skill.dirName}" must equal frontmatter name "${skill.frontmatter.name}"`,
      });
    }
    if (skill.body.includes("$ARGUMENTS") && skill.frontmatter.args !== "substituted") {
      ctx.addIssue({
        code: "custom",
        path: ["frontmatter", "args"],
        message: 'body contains "$ARGUMENTS" but args is not "substituted"',
      });
    }
    if (
      skill.frontmatter["disable-model-invocation"] === true &&
      skill.codexPolicy?.allowImplicitInvocation !== false
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["codexPolicy"],
        message:
          "disable-model-invocation: true needs agents/openai.yaml with policy.allow_implicit_invocation: false (Codex reads no frontmatter switch)",
      });
    }
  });

// ---------------------------------------------------------------------------
// §4 McpServerDef
// ---------------------------------------------------------------------------

/** Tokens that are known by what they start with. */
const TOKEN_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)-[A-Za-z0-9]{16,}/, // OpenAI / Stripe style
  /\bgh[pousr]_[A-Za-z0-9]{20,}/, // GitHub tokens
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/, // Slack tokens
  // JWT, from its first dot back to the one before. Looked for from its start, a text with that start again and
  // again took the square of the time, and so did any letters where the look back came before the dot.
  /\.(?<=\beyJ[A-Za-z0-9_-]{10,}\.)[A-Za-z0-9_-]{10}/,
];

/** More of them, which `env` takes: a pattern that is added above stops the projects that have such a value. */
const NEWER_TOKEN_PATTERNS: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI and Anthropic, with the kind of key in it
  /\b[rs]k_live_[A-Za-z0-9]{16,}/, // Stripe
  /\bgithub_pat_[A-Za-z0-9_]{20,}/, // GitHub, fine-grained
];

/** Whether the text has a token in it. It says nothing of one that has no such start. */
export const hasKnownToken = (text: string): boolean =>
  [...TOKEN_PATTERNS, ...NEWER_TOKEN_PATTERNS].some((pattern) => pattern.test(text));

/**
 * Patterns that flag an env VALUE as a likely literal secret. The neutral source
 * must reference secrets via env-var expansion (e.g. `${MY_TOKEN}`), never inline
 * them (extends the protect-sensitive conventions to the mapping layer).
 */
const SECRET_ISH_PATTERNS: RegExp[] = [
  ...TOKEN_PATTERNS,
  /^[A-Fa-f0-9]{40,}$/, // long hex blob
  /^[A-Za-z0-9+/]{40,}={0,2}$/, // long base64 blob
];

function looksLikeSecret(value: string): boolean {
  return SECRET_ISH_PATTERNS.some((re) => re.test(value));
}

export const mcpTransportSchema = z.enum(["stdio", "http", "sse"]);

/**
 * The most characters that a server's name can take where a message shows it. It is told once for each text of
 * the server that names a variable, so without a maximum a file of 80 KB took 3.6 GB of memory. The number is
 * that of the official MCP registry (`maxLength` of `name` in its `server.schema.json`), so each name from
 * there fits.
 */
export const LONGEST_SERVER_NAME = 200;

/** `printable` makes six characters of one that cannot be seen, and those are what is told. */
const serverNameSchema = z
  .string()
  .min(1)
  .refine((name) => printable(name).length <= LONGEST_SERVER_NAME, {
    error: `takes more than ${LONGEST_SERVER_NAME} characters to show`,
  });

export const mcpServerDefSchema = z
  .strictObject({
    name: serverNameSchema,
    transport: mcpTransportSchema,
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    url: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    targets: z.array(agentTargetIdSchema).optional(),
  })
  .superRefine((server, ctx) => {
    if (server.transport === "stdio" && !server.command) {
      ctx.addIssue({
        code: "custom",
        path: ["command"],
        message: "stdio transport requires a command",
      });
    }
    if ((server.transport === "http" || server.transport === "sse") && !server.url) {
      ctx.addIssue({
        code: "custom",
        path: ["url"],
        message: `${server.transport} transport requires a url`,
      });
    }
    for (const [key, value] of Object.entries(server.env ?? {})) {
      if (looksLikeSecret(value)) {
        ctx.addIssue({
          code: "custom",
          path: ["env", key],
          message: `env value for "${key}" looks like a literal secret. Use an env-var reference (\${VAR})`,
        });
      }
    }
  });

export const mcpServersFileSchema = listOfEntries(mcpServerDefSchema);

// ---------------------------------------------------------------------------
// §4b Declared plugin dependencies (spec 010 US8, decision S12)
// ---------------------------------------------------------------------------

/**
 * One third-party plugin this repository's own skills route to.
 *
 * The record answers "what does this repository depend on?" and deliberately NOT "what is
 * installed on this machine?" — the second has no source CI can read, and asserting it is
 * prohibited by FR-025. `/plugin` answers that at runtime, where it is answerable.
 *
 * Every field is required and non-empty by design. An entry that cannot state its role or its
 * tie-break against the repository-owned equivalent is the finding, not the record; and
 * `routedFrom` is the evidence the plugin is a dependency at all, which is what turns findings
 * E3/E4/E5 from a judgement call into a decidable one.
 */
export const declaredPluginSchema = z.strictObject({
  /** Plugin identifier as installed. */
  name: z.string().min(1),
  /** What this repository uses it for. */
  role: z.string().min(1, "role must state what this repository uses the plugin for"),
  /** Why it is preferred over, or how it defers to, the repository-owned equivalent. */
  tieBreak: z.string().min(1, "tieBreak must state how this plugin relates to what OE owns"),
  /**
   * Repo-relative paths of the skills or instruction blocks that route to it. Existence is
   * checked by `declared-plugins.test.ts`, not here: a schema that stats the filesystem cannot
   * validate a fixture, and every caller of this schema runs inside the repository anyway.
   */
  routedFrom: z.array(z.string().min(1)).min(1, "a plugin nothing routes to is not a dependency"),
});

export const declaredPluginsFileSchema = listOfEntries(declaredPluginSchema);

export type DeclaredPlugin = z.infer<typeof declaredPluginSchema>;

// ---------------------------------------------------------------------------
// §5 GeneratedManifest
// ---------------------------------------------------------------------------

/** Emitted-file attribution: a target id, or "shared" for the common AGENTS.md core. */
export const manifestTargetSchema = z.union([agentTargetIdSchema, z.literal("shared")]);

/** An emitter family, or "fidelity" for the generate-owned fidelity outputs. */
export const manifestFamilySchema = z.union([emitterFamilySchema, z.literal("fidelity")]);

export const manifestFileSchema = z.strictObject({
  path: z.string().min(1),
  sha256: z.string().min(1),
  /**
   * `baselineHash`, for a file that can have keys of the user's in it. `sha256` is of the generated text,
   * so it says nothing of the file once a plugin was installed there.
   */
  baseline: z.string().min(1).optional(),
  target: manifestTargetSchema,
  source: z.string(),
  family: manifestFamilySchema,
});

/** Its `target` is any text, since a manifest can name an agent that this toolkit does not know. */
export const manifestLeftOutSchema = manifestFileSchema
  .omit({ family: true })
  .extend({ target: z.string().min(1) });

export const manifestSourceSchema = z.strictObject({
  path: z.string().min(1),
  sha256: z.string().min(1),
});

/** Many times the agents there are, so that a list with a fault in every entry is told as one. */
const MOST_TARGETS = 1_000;

/**
 * The target set generate ran for, sorted. Recorded explicitly because the file entries cannot
 * carry it: a target whose outputs are all shared, or deduped into another target's identical
 * file (copilot's `.mcp.json` under claude's), owns no entry. Manifests written before this
 * field lack it; readers fall back to the entries' targets for those.
 */
export const manifestTargetsSchema = z
  .array(agentTargetIdSchema)
  .max(MOST_TARGETS, `it has more than ${MOST_TARGETS} entries`);

/**
 * The manifest is committed AND regenerated on every run, so it must be
 * byte-stable across runs with unchanged inputs (idempotence, V2/SC-003). It
 * therefore carries NO wall-clock timestamp — only the stable toolkit version
 * plus content hashes. `check` does not compare it: it re-derives the emitted
 * files and the fidelity meta files and byte-compares those. The manifest's own
 * stability is pinned by generate.test.ts ("output is deterministic and
 * byte-stable across runs").
 */
export const generatedManifestSchema = z.strictObject({
  toolkitVersion: z.string().min(1),
  targets: manifestTargetsSchema.optional(),
  files: z.array(manifestFileSchema),
  /**
   * What was last written for agents that this run left out, as `--targets` can. The files are still there,
   * and when their agent is back, this tells them from the user's own. They are not in `files`, because
   * nothing generates them now, so they may be edited.
   */
  leftOut: z.array(manifestLeftOutSchema).optional(),
  /**
   * Files of the user's own that stood where one is generated when its agent was added. They are left
   * alone, and noted here because on the next run the agent is no new one.
   */
  notOurs: z.array(z.string().min(1)).optional(),
  /**
   * The files of `.agents/` that a commit can bring, so none that git ignores. All of them where it ignores
   * every one, where it cannot say, or where there is no repository.
   */
  sources: z.array(manifestSourceSchema),
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type BlockScope = z.infer<typeof blockScopeSchema>;
export type InstructionBlockFrontmatter = z.infer<typeof instructionBlockFrontmatterSchema>;
export type SkillArgs = z.infer<typeof skillArgsSchema>;
export type NeutralSkillFrontmatter = z.infer<typeof neutralSkillFrontmatterSchema>;
export type NeutralSkill = z.infer<typeof neutralSkillSchema>;
export type McpTransport = z.infer<typeof mcpTransportSchema>;
export type McpServerDef = z.infer<typeof mcpServerDefSchema>;
export type ManifestTarget = z.infer<typeof manifestTargetSchema>;
export type ManifestFile = z.infer<typeof manifestFileSchema>;
export type ManifestSource = z.infer<typeof manifestSourceSchema>;
export type GeneratedManifest = z.infer<typeof generatedManifestSchema>;

// ---------------------------------------------------------------------------
// §6 FidelityReport
// ---------------------------------------------------------------------------

export const fidelityTierSchema = z.enum([
  "clean",
  "target-native",
  "degraded",
  "skipped",
  /**
   * Scoped away from a target that still reads the skill in place and cannot be told not to, or for the
   * user alone to start where nothing keeps the model from it.
   */
  "visible-not-enforced",
  "claude-scoped",
  "integration-owned",
  "unplaceable",
]);

export const fidelityRowSchema = z.strictObject({
  item: z.string().min(1),
  tier: fidelityTierSchema,
  reason: z.string(),
});

export const fidelityReportSchema = z.strictObject({
  perTarget: z.record(z.string(), z.array(fidelityRowSchema)),
});

export type FidelityTier = z.infer<typeof fidelityTierSchema>;
export type FidelityRow = z.infer<typeof fidelityRowSchema>;
export type FidelityReport = z.infer<typeof fidelityReportSchema>;
