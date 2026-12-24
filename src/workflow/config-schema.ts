import { z } from "zod";

/**
 * `.outputease-workflow/config.json`, the workflow project's own settings (data-model §2). The
 * setup creates it as `{ "scopes": [], "checks": [] }` when absent and never rewrites it.
 *
 * - `scopes`: the scope list the commit check enforces when it is non-empty (FR-021). Each
 *   entry a non-empty string, no entry twice.
 * - `checks`: command lines `/dev-check` runs from the repository top (FR-030). Each entry a
 *   non-empty string; an entry may repeat.
 *
 * Both keys are optional: a missing key is no list, not a fault, as `/dev-check` reads it. The
 * object is loose, so any other key is the project's own and is kept.
 *
 * `commit-msg.cjs` cannot import this schema (it is dependency-free), so it carries a hand check
 * of the same rules; `commit-check-config.test.ts` feeds both the same documents and they must
 * agree. "Non-empty" is by length, so neither side trims.
 */
export const WorkflowConfigSchema = z.looseObject({
  scopes: z
    .array(z.string().min(1, "a scopes entry is an empty string"))
    .refine((scopes) => new Set(scopes).size === scopes.length, "scopes has a repeated entry")
    .optional(),
  checks: z.array(z.string().min(1, "a checks entry is an empty string")).optional(),
});

export type WorkflowConfig = z.infer<typeof WorkflowConfigSchema>;
