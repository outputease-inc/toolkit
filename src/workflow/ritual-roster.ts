/**
 * The ritual skills the workflow-only setup may change (FR-004's roster, research L1 and L2):
 * the skills FR-030 to FR-035 change, plus capture and develop-idea (FR-010).
 *
 * This is the one place the roster lives. The preset characterization test leaves these
 * skills' files unhashed, and every other module that needs the list imports it from here;
 * nothing restates it.
 */
export const RITUAL_ROSTER = [
  "capture",
  "checkpoint",
  "commit",
  "dev-check",
  "develop-idea",
  "first-run",
  "quickstart",
  "session-end",
  "speckit-archive",
] as const;
