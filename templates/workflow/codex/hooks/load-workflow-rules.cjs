#!/usr/bin/env node
/**
 * SessionStart hook: puts the workflow rules in front of Codex.
 *
 * Codex adds a SessionStart hook's output to the session as context. It runs this one at the start
 * and again after it compacts a long session, so the rules come back. The rules are in
 * `.outputease-workflow/workflow-rules.md`.
 *
 * This hook blocks nothing. When the file cannot be loaded, a notice takes the place of the rules,
 * and the session starts as usual.
 */

const { lstatSync, readFileSync, realpathSync } = require("node:fs");
const { join, sep } = require("node:path");

const RULES = ".outputease-workflow/workflow-rules.md";

/** In bytes, and many times what the rules take. */
const LONGEST = 256_000;

const NOTICE =
  `The workflow rules were not loaded. ${RULES} is missing, empty, unreadable, over 256 kB, or a ` +
  "link, or its folder is a link that leads out of this project. " +
  `To restore it, run \`git checkout HEAD -- ${RULES}\` in the project's top folder. ` +
  "If that does not help, delete the file, or the link where it or its folder is one. Then take " +
  "the file's path out of `files` and `kept` in `.outputease`, and run `outputease update`, " +
  "which adds the file back.";

/**
 * The rules text, or null. This file is in `<project>/.codex/hooks/`, wherever Codex started.
 *
 * A branch can put a link there, to a file outside the project or to this program's own settings,
 * and what it leads to would go to the model. So only a file of the project's own is read.
 */
function readRules() {
  try {
    const top = realpathSync(join(__dirname, "..", ".."));
    const file = join(top, RULES);
    const entry = lstatSync(file);
    if (!entry.isFile() || entry.size > LONGEST) return null;
    if (!realpathSync(file).startsWith(top.endsWith(sep) ? top : top + sep)) return null;
    const text = readFileSync(file, "utf8");
    return text.trim() === "" ? null : text;
  } catch {
    return null;
  }
}

const rules = readRules();
if (rules === null) process.stderr.write(`${NOTICE}\n`);

// Codex rejects any other key here, and would read plain text that starts with { or [ as JSON.
process.stdout.write(
  JSON.stringify({
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: rules ?? NOTICE },
  }),
);
