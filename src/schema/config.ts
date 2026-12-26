import { z } from "zod";

/**
 * The features a project can have. A row of a dataset may depend on one of them, as in
 * `condition: "has_auth"`, and both dataset validators refuse a `has_*` name that is not here.
 */
export const featuresSchema = z.object({
  has_frontend: z.boolean().default(true),
  has_auth: z.boolean().default(false),
  has_database: z.boolean().default(false),
  has_ci: z.boolean().default(false),
  has_e2e_tests: z.boolean().default(false),
  has_integration_tests: z.boolean().default(false),
  has_typecheck: z.boolean().default(false),
  has_dependabot: z.boolean().default(false),
  has_github_mcp: z.boolean().default(false),
  has_docs: z.boolean().default(false),
  has_email: z.boolean().default(false),
  has_payments: z.boolean().default(false),
  has_api: z.boolean().default(false),
  has_realtime: z.boolean().default(false),
  has_cms: z.boolean().default(false),
  has_analytics: z.boolean().default(false),
  has_file_uploads: z.boolean().default(false),
  package_runner: z.string().default("npx"),
});
