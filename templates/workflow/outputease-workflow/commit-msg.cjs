"use strict";
/**
 * Commit message check, dependency free.
 *
 *   node .outputease-workflow/commit-msg.cjs <message-file>
 *   node .outputease-workflow/commit-msg.cjs --from <ref> [--to <ref>]
 *
 * The commit-msg hook runs the first form with the message file git hands the hook. CI runs the
 * second form on the commits in <from>..<to>; --to defaults to HEAD. Either way it blocks exactly
 * the messages commitlint 21.3.0 blocks with @commitlint/config-conventional 21.3.0 and these
 * overrides: a header of at most 100 characters, an optional scope, and a subject that is not
 * start case, pascal case, or upper case. When .outputease-workflow/config.json lists scopes,
 * the scope must be one of them, as commitlint's scope-enum rule checks it.
 *
 * The behaviour follows commitlint's own code at that release, and the comments name the file
 * each part comes from: @commitlint/cli (edit mode), @commitlint/read and
 * @conventional-changelog/git-client 3.2.1 (range mode), @commitlint/lint,
 * @commitlint/is-ignored, @commitlint/rules, and @commitlint/ensure, conventional-commits-parser
 * 7.1.6, the conventional-changelog-conventionalcommits 10.4.3 header patterns, es-toolkit 1.54.0
 * (the case functions, on lodash 4.17.21's word patterns), and semver 7.
 *
 * Exit codes: 0 every message passes, 1 a message is blocked, 2 the check cannot run (usage, an
 * unreadable message file, a range git cannot read). Any exit but 0 blocks the commit, so a check
 * that cannot run fails rather than skipping.
 *
 * Node.js 18 APIs only, and no network.
 */

const { spawnSync } = require("node:child_process");
const { closeSync, openSync, readFileSync, readSync, statSync } = require("node:fs");
const path = require("node:path");

const CHECK_NAME = "commit message check";
const CONFIG_DISPLAY = ".outputease-workflow/config.json";
const USAGE = [
  "usage: node .outputease-workflow/commit-msg.cjs <message-file>",
  "       node .outputease-workflow/commit-msg.cjs --from <ref> [--to <ref>]",
];

/**
 * Control characters, whatever else can break a line, and what turns the direction of a text. Also the
 * bracket of ##[, which starts a command in the log of GitHub Actions, wherever in a line it stands.
 */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]|(?<=##)\[/gu;

/**
 * Print these lines, with each of those characters as its code, \u001b. Anyone can write the commits
 * that CI checks. A line break in one of their headers could otherwise start a line of the log that
 * the CI service takes for a command.
 */
function say(lines) {
  const shown = lines.map((line) =>
    line.replace(UNSEEN, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`),
  );
  process.stderr.write(`${shown.join("\n")}\n`);
}

/** The type list of @commitlint/config-conventional 21.3.0. */
const TYPES = [
  "build",
  "chore",
  "ci",
  "docs",
  "feat",
  "fix",
  "perf",
  "refactor",
  "revert",
  "style",
  "test",
];
const MAX_LENGTH = 100;
/**
 * Above this the letter case of a header is not judged. Its length blocks it already, and on a text made
 * for it the pattern for quoted spans takes minutes.
 */
const MAX_LENGTH_FOR_CASE = 1000;

/** conventional-commits-parser 7.1.6 dist/utils.js. */
const SCISSORS = "------------------------ >8 ------------------------";

/** The header patterns of conventional-changelog-conventionalcommits 10.4.3 (src/parser.js). */
const HEADER_PATTERN = /^([^\s:()!]*)(?:\((.*)\))?!?: (.*)$/;
const BREAKING_HEADER_PATTERN = /^([^\s:()!]*)(?:\((.*)\))?!: (.*)$/;

/**
 * The regexes conventional-commits-parser 7.1.6 (dist/regex.js) builds from that preset's
 * options: note keywords BREAKING CHANGE and BREAKING-CHANGE, issue prefix #. They decide which
 * lines are footer lines. References, mentions, and reverts change no rule's result here.
 */
const NOTES_PATTERN = /^(?:\*\s+)?(BREAKING CHANGE|BREAKING-CHANGE):\s*(.*)/i;
const FOOTER_TOKEN_PATTERN = /^(?:BREAKING CHANGE|[\w-]+)(?::\s+|\s+(?:#)).+/i;
const GPG_LINE = /^\s*gpg:/;

/** @commitlint/ensure 21.3.0 lib/max-line-length.js. */
const URL_PATTERN = /\bhttps?:\/\/\S+/;
const TRAILER_EMAIL_PATTERN = /^[\w-]+:\s.*<[^<>\s@]+@[^<>\s@]+>\s*$/;

/** @commitlint/ensure 21.3.0 lib/case.js: quoted spans are left out before a case test. */
const QUOTED_SPANS = /`.*?`|".*?"|(?<![\p{L}\p{M}\p{N}])'.*?'(?![\p{L}\p{M}\p{N}])/gu;

/**
 * semver 7.7.4's strict FULL grammar (internal/re.js). semver matches with bounded forms of the
 * same quantifiers, which cannot bind under its 256 character cap, so the plain form is equal.
 */
const SEMVER_FULL =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:\d*[a-zA-Z-][a-zA-Z0-9-]*|0|[1-9]\d*)(?:\.(?:\d*[a-zA-Z-][a-zA-Z0-9-]*|0|[1-9]\d*))*))?(?:\+([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?$/;
const SEMVER_MAX_LENGTH = 256;

/** semver.valid() with no options (semver 7.7.4 classes/semver.js). */
function isValidSemver(version) {
  if (version.length > SEMVER_MAX_LENGTH) return false;
  const match = version.trim().match(SEMVER_FULL);
  if (!match) return false;
  return [match[1], match[2], match[3]].every((part) => Number(part) <= Number.MAX_SAFE_INTEGER);
}

/** isSemver of @commitlint/is-ignored 21.3.0 lib/defaults.js. */
function isSemverCommit(commit) {
  const firstLine = commit.split("\n")[0];
  const stripped = firstLine
    .replace(/^chore(\([^)]+\))?:/, "")
    .replace(/\[(skip|ci)(-|\s)(ci|skip)\]/i, "")
    .replace(/\((skip|ci)(-|\s)(ci|skip)\)/i, "")
    .trim();
  return isValidSemver(stripped);
}

/**
 * The ten default ignore matchers of @commitlint/is-ignored 21.3.0 (lib/defaults.js). The first is one
 * pattern there, which takes minutes on a long line of " into into into", so here it is three.
 */
const IGNORE_MATCHERS = [
  (commit) =>
    /^Merge pull request/.test(commit) ||
    /^Merge branch .*(?:\r?\n|$)/.test(commit) ||
    (/^Merge (.*)(?:\r?\n|$)/.exec(commit)?.[1] ?? "").includes(" into "),
  (commit) => /^(Merge tag (.*?))(?:\r?\n|$)/.test(commit),
  (commit) => /^(R|r)evert (.*)/.test(commit),
  (commit) => /^(R|r)eapply (.*)/.test(commit),
  (commit) => /^(amend|fixup|squash)!/.test(commit),
  isSemverCommit,
  (commit) => /^(Merged (.*?)(in|into) (.*)|Merged PR (.*): (.*))/.test(commit),
  (commit) => /^Merge remote-tracking branch(\s*)(.*)/.test(commit),
  (commit) => /^Automatic merge(.*)/.test(commit),
  (commit) => /^Auto-merged (.*?) into (.*)/.test(commit),
];

/** conventional-commits-parser 7.1.6 dist/utils.js trimNewLines. */
function trimNewLines(input) {
  const match = input.match(/[^\r\n]/);
  if (!match || typeof match.index !== "number") return "";
  const firstIndex = match.index;
  let lastIndex = input.length - 1;
  while (input[lastIndex] === "\r" || input[lastIndex] === "\n") lastIndex -= 1;
  return input.substring(firstIndex, lastIndex + 1);
}

/** conventional-commits-parser 7.1.6 dist/utils.js appendLine. */
function appendLine(source, line) {
  return source ? `${source}\n${line || ""}` : line || "";
}

/**
 * Header, type, scope, subject, body, and footer, as conventional-commits-parser 7.1.6
 * (dist/CommitParser.js) parses them with the options @commitlint/parse 21.3.0 passes: the
 * preset's patterns, no field pattern, and in edit mode git's comment string. A null comment
 * string skips the scissors cut and the comment filter; the gpg line filter always applies.
 */
function parseMessage(message, commentChar) {
  const rawLines = trimNewLines(message).split(/\r?\n/);
  let lines;
  if (commentChar) {
    const cut = rawLines.indexOf(`${commentChar} ${SCISSORS}`);
    const kept = cut === -1 ? rawLines : rawLines.slice(0, cut);
    lines = kept.filter((line) => !line.startsWith(commentChar) && !GPG_LINE.test(line));
  } else {
    lines = rawLines.filter((line) => !GPG_LINE.test(line));
  }

  const commit = { header: null, type: null, scope: null, subject: null, body: null, footer: null };
  let index = 0;

  // The header is the first remaining line; an empty one leaves the header null.
  const first = lines[index];
  index += 1;
  if (first) {
    commit.header = first;
    const match = first.match(BREAKING_HEADER_PATTERN) || first.match(HEADER_PATTERN);
    if (match) {
      commit.type = match[1] || null;
      commit.scope = match[2] || null;
      commit.subject = match[3] || null;
    }
  }

  const available = () => index < lines.length;

  // A note line, such as BREAKING CHANGE: x, starts the footer and takes the lines after it.
  const parseNotes = () => {
    if (!available() || !NOTES_PATTERN.test(lines[index])) return false;
    commit.footer = appendLine(commit.footer, lines[index]);
    index += 1;
    while (available()) {
      if (parseNotes()) return true;
      const isFooterToken = FOOTER_TOKEN_PATTERN.test(lines[index]);
      commit.footer = appendLine(commit.footer, lines[index]);
      index += 1;
      if (isFooterToken) break;
    }
    return true;
  };

  const parseBodyAndFooter = (isBody) => {
    if (!available()) return isBody;
    const isStillBody = !FOOTER_TOKEN_PATTERN.test(lines[index]) && isBody;
    if (isStillBody) {
      commit.body = appendLine(commit.body, lines[index]);
    } else {
      commit.footer = appendLine(commit.footer, lines[index]);
    }
    index += 1;
    return isStillBody;
  };

  let isBody = true;
  while (available()) {
    if (parseNotes()) {
      isBody = false;
      continue;
    }
    if (!parseBodyAndFooter(isBody)) isBody = false;
  }

  if (commit.body) commit.body = trimNewLines(commit.body);
  if (commit.footer) commit.footer = trimNewLines(commit.footer);
  return commit;
}

/** @commitlint/ensure 21.3.0 lib/max-line-length.js. */
function linesFit(text) {
  return text
    .split(/\r?\n/)
    .every(
      (line) =>
        line.length <= MAX_LENGTH || URL_PATTERN.test(line) || TRAILER_EMAIL_PATTERN.test(line),
    );
}

/*
 * The case functions @commitlint/ensure 21.3.0 (lib/to-case.js) takes from es-toolkit/compat, as
 * es-toolkit 1.54.0 builds them: startCase, camelCase, and upperFirst over deburr,
 * normalizeForCase, and lodash 4.17.21's word patterns (dist/compat/_internal/words.js, which
 * copies lodash's _unicodeWords, _asciiWords, and _hasUnicodeWord). The word patterns work on
 * UTF-16 code units, with no u flag, as lodash's do.
 */
const rsAstralRange = "\\ud800-\\udfff";
const rsComboRange = "\\u0300-\\u036f\\ufe20-\\ufe2f\\u20d0-\\u20ff";
const rsDingbatRange = "\\u2700-\\u27bf";
const rsLowerRange = "a-z\\xdf-\\xf6\\xf8-\\xff";
const rsUpperRange = "A-Z\\xc0-\\xd6\\xd8-\\xde";
const rsVarRange = "\\ufe0e\\ufe0f";
// The space after \u206f is part of the range list, as in lodash.
const rsBreakRange =
  "\\xac\\xb1\\xd7\\xf7\\x00-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\xbf\\u2000-\\u206f \\t\\x0b\\f\\xa0\\ufeff\\n\\r\\u2028\\u2029\\u1680\\u180e\\u2000\\u2001\\u2002\\u2003\\u2004\\u2005\\u2006\\u2007\\u2008\\u2009\\u200a\\u202f\\u205f\\u3000";
const rsApos = "['\u2019]";
const rsBreak = `[${rsBreakRange}]`;
const rsCombo = `[${rsComboRange}]`;
const rsDigits = "\\d+";
const rsDingbat = `[${rsDingbatRange}]`;
const rsLower = `[${rsLowerRange}]`;
const rsMisc = `[^${rsAstralRange}${rsBreakRange}${rsDigits}${rsDingbatRange}${rsLowerRange}${rsUpperRange}]`;
const rsModifier = `(?:${rsCombo}|\\ud83c[\\udffb-\\udfff])`;
const rsNonAstral = `[^${rsAstralRange}]`;
const rsRegional = "(?:\\ud83c[\\udde6-\\uddff]){2}";
const rsSurrPair = "[\\ud800-\\udbff][\\udc00-\\udfff]";
const rsUpper = `[${rsUpperRange}]`;
const rsZWJ = "\\u200d";
const rsMiscLower = `(?:${rsLower}|${rsMisc})`;
const rsMiscUpper = `(?:${rsUpper}|${rsMisc})`;
const rsOptContrLower = `(?:${rsApos}(?:d|ll|m|re|s|t|ve))?`;
const rsOptContrUpper = `(?:${rsApos}(?:D|LL|M|RE|S|T|VE))?`;
const reOptMod = `${rsModifier}?`;
const rsOptVar = `[${rsVarRange}]?`;
const rsOptJoin = `(?:${rsZWJ}(?:${[rsNonAstral, rsRegional, rsSurrPair].join("|")})${rsOptVar}${reOptMod})*`;
const rsOrdLower = "\\d*(?:1st|2nd|3rd|(?![123])\\dth)(?=\\b|[A-Z_])";
const rsOrdUpper = "\\d*(?:1ST|2ND|3RD|(?![123])\\dTH)(?=\\b|[a-z_])";
const rsSeq = rsOptVar + reOptMod + rsOptJoin;
const rsEmoji = `(?:${[rsDingbat, rsRegional, rsSurrPair].join("|")})${rsSeq}`;

/** Strings that need the fuller pattern below to find their words. */
const HAS_UNICODE_WORD = /[a-z][A-Z]|[A-Z]{2}[a-z]|[0-9][a-zA-Z]|[a-zA-Z][0-9]|[^a-zA-Z0-9 ]/;
/** Words made of ASCII letters and digits only. */
const ASCII_WORD = /[^\x00-\x2f\x3a-\x40\x5b-\x60\x7b-\x7f]+/g;
/** Words in mixed case, with contractions, ordinals, digits, and emoji. */
const UNICODE_WORD = RegExp(
  [
    `${rsUpper}?${rsLower}+${rsOptContrLower}(?=${[rsBreak, rsUpper, "$"].join("|")})`,
    `${rsMiscUpper}+${rsOptContrUpper}(?=${[rsBreak, rsUpper + rsMiscLower, "$"].join("|")})`,
    `${rsUpper}?${rsMiscLower}+${rsOptContrLower}`,
    `${rsUpper}+${rsOptContrUpper}`,
    rsOrdUpper,
    rsOrdLower,
    rsDigits,
    rsEmoji,
  ].join("|"),
  "g",
);

/** es-toolkit lodashWords. String.prototype.match resets a g pattern, so sharing them is safe. */
function words(string) {
  const pattern = HAS_UNICODE_WORD.test(string) ? UNICODE_WORD : ASCII_WORD;
  const matched = string.match(pattern);
  return matched === null ? [] : Array.from(matched);
}

/** es-toolkit dist/string/deburr.js: the letters it spells out rather than decomposes. */
const DEBURR_LETTERS = new Map([
  ["\u00c6", "Ae"],
  ["\u00d0", "D"],
  ["\u00d8", "O"],
  ["\u00de", "Th"],
  ["\u00df", "ss"],
  ["\u00e6", "ae"],
  ["\u00f0", "d"],
  ["\u00f8", "o"],
  ["\u00fe", "th"],
  ["\u0110", "D"],
  ["\u0111", "d"],
  ["\u0126", "H"],
  ["\u0127", "h"],
  ["\u0131", "i"],
  ["\u0132", "IJ"],
  ["\u0133", "ij"],
  ["\u0138", "k"],
  ["\u013f", "L"],
  ["\u0140", "l"],
  ["\u0141", "L"],
  ["\u0142", "l"],
  ["\u0149", "'n"],
  ["\u014a", "N"],
  ["\u014b", "n"],
  ["\u0152", "Oe"],
  ["\u0153", "oe"],
  ["\u0166", "T"],
  ["\u0167", "t"],
  ["\u017f", "s"],
]);

/** The combining mark ranges es-toolkit's deburr drops. */
function isCombiningMark(code) {
  return (
    (code >= 0x300 && code <= 0x36f) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe20 && code <= 0xfe2f)
  );
}

/**
 * The compat deburr's table for U+00C0 to U+017F (dist/compat/string/deburr.js), built as it
 * builds it: each letter spelled out, or decomposed with its combining marks dropped.
 */
const DEBURRED = [];
for (let code = 0xc0; code <= 0x17f; code += 1) {
  const letter = String.fromCharCode(code);
  const spelled = DEBURR_LETTERS.get(letter);
  if (spelled !== undefined) {
    DEBURRED.push(spelled);
    continue;
  }
  const decomposed = letter.normalize("NFD");
  let plain = "";
  for (let index = 0; index < decomposed.length; index += 1) {
    const unit = decomposed[index];
    if (!isCombiningMark(decomposed.charCodeAt(index))) plain += DEBURR_LETTERS.get(unit) ?? unit;
  }
  DEBURRED.push(plain);
}

/** es-toolkit compat deburr: only U+00C0 to U+017F change; combining marks are dropped. */
function deburr(str) {
  let result = "";
  for (let index = 0; index < str.length; index += 1) {
    const code = str.charCodeAt(index);
    if (code >= 0xc0 && code <= 0x17f) {
      result += DEBURRED[code - 0xc0];
    } else if (!isCombiningMark(code)) {
      result += str[index];
    }
  }
  return result;
}

/** es-toolkit compat normalizeForCase: apostrophes go, so a contraction stays one word. */
function normalizeForCase(str) {
  return str.replace(/['\u2019]/g, "");
}

/** es-toolkit compat startCase: each word's first letter in upper case, the rest kept. */
function startCase(str) {
  const parts = words(normalizeForCase(deburr(str)).trim());
  let result = "";
  for (const word of parts) {
    if (result) result += " ";
    const firstLength = word.codePointAt(0) > 0xffff ? 2 : 1;
    result += word.slice(0, firstLength).toUpperCase() + word.slice(firstLength);
  }
  return result;
}

/** es-toolkit capitalize. */
function capitalize(str) {
  return str.charAt(0).toUpperCase() + str.slice(1).toLowerCase();
}

/** es-toolkit compat camelCase. */
function camelCase(str) {
  const parts = words(normalizeForCase(deburr(str)));
  if (parts.length === 0) return "";
  const [first, ...rest] = parts;
  return `${first.toLowerCase()}${rest.map((word) => capitalize(word)).join("")}`;
}

/** es-toolkit upperFirst. */
function upperFirst(str) {
  return str.substring(0, 1).toUpperCase() + str.substring(1);
}

/** @commitlint/ensure 21.3.0 lib/to-case.js, for the cases the blocking rules name. */
function toCase(input, target) {
  switch (target) {
    case "lower-case":
      return input.toLowerCase();
    case "upper-case":
      return input.toUpperCase();
    case "start-case":
      return startCase(input);
    case "pascal-case":
      return upperFirst(camelCase(input));
    default:
      throw new TypeError(`unknown case ${target}`);
  }
}

/**
 * @commitlint/ensure 21.3.0 lib/case.js: true when the text, quoted spans left out, is already
 * in the target case, or when the case cannot be judged.
 */
function ensureCase(raw, target) {
  const input = String(raw).replace(QUOTED_SPANS, "").trim();
  const transformed = toCase(input, target);
  if (transformed === "" || /^\d/.test(transformed)) return true;
  return transformed === input;
}

/**
 * @commitlint/rules 21.3.0 lib/subject-case.js: only a subject whose first character, after
 * leading whitespace, is a cased letter is judged.
 */
const STARTS_WITH_CASED_LETTER = /^[\p{Ll}\p{Lu}\p{Lt}]/iu;

/** The cases the subject must not be in. */
const SUBJECT_CASES_BLOCKED = ["start-case", "pascal-case", "upper-case"];

/** @commitlint/rules 21.3.0 lib/scope-enum.js, with the default delimiters. */
function scopeInList(scope, scopes) {
  const pieces = scope.split(/\/|\\|, ?/);
  return pieces.every((piece) => scopes.includes(piece)) || scopes.includes(scope);
}

/** A value of the project's, in a message. The quotes show where it ends, so it has none of its own. */
const quoted = (value) => `"${value.replace(/"/g, "\\u0022")}"`;

/**
 * The blocking rules, in the order commitlint reports them. Each failure is
 * { rule, message }. The rules are @commitlint/rules 21.3.0's.
 */
function evaluateRules(commit, scopes) {
  const failures = [];
  const fail = (rule, message) => failures.push({ rule, message });
  const { header, type, scope, subject, body, footer } = commit;

  if (body && !linesFit(body)) {
    fail("body-max-line-length", `body lines must not be longer than ${MAX_LENGTH} characters`);
  }
  if (footer && !linesFit(footer)) {
    fail("footer-max-line-length", `footer lines must not be longer than ${MAX_LENGTH} characters`);
  }
  if (header && /^BREAKING[ -]CHANGE:/.test(header)) {
    fail(
      "header-breaking-change",
      "header must not start with BREAKING CHANGE; mark a breaking change with ! after the type, or with a BREAKING CHANGE footer",
    );
  }
  if (typeof header !== "string") {
    fail("header-max-length", "the message has no header line");
  } else if (header.length > MAX_LENGTH) {
    fail(
      "header-max-length",
      `header must not be longer than ${MAX_LENGTH} characters, current length is ${header.length}`,
    );
  }
  if (header) {
    const startsWithSpace = header.length > header.trimStart().length;
    const endsWithSpace = header.length > header.trimEnd().length;
    if (startsWithSpace && endsWithSpace) {
      fail("header-trim", "header must not be surrounded by whitespace");
    } else if (startsWithSpace) {
      fail("header-trim", "header must not start with whitespace");
    } else if (endsWithSpace) {
      fail("header-trim", "header must not end with whitespace");
    }
  }
  const judgesCase = typeof header === "string" && header.length <= MAX_LENGTH_FOR_CASE;
  if (
    judgesCase &&
    typeof subject === "string" &&
    STARTS_WITH_CASED_LETTER.test(subject.trimStart())
  ) {
    const matched = SUBJECT_CASES_BLOCKED.filter((target) => ensureCase(subject, target));
    if (matched.length > 0) fail("subject-case", `subject must not be ${matched.join(", ")}`);
  }
  if (!(subject || "").length) {
    fail("subject-empty", "subject may not be empty");
  }
  // lib/subject-full-stop.js, including its `|| 0`: no colon gives -1, which is truthy.
  const colonIndex = (header && header.indexOf(":")) || 0;
  const colonLast = colonIndex > 0 && colonIndex === header.length - 1;
  if (!colonLast && header && header[header.length - 1] === "." && header.slice(-3) !== "...") {
    fail("subject-full-stop", "subject may not end with a full stop");
  }
  if (judgesCase && type && !ensureCase(type, "lower-case")) {
    fail("type-case", "type must be lower case");
  }
  if (!(type || "").length) {
    fail("type-empty", "type may not be empty");
  }
  if (type && !TYPES.includes(type)) {
    fail("type-enum", `type must be one of [${TYPES.join(", ")}]`);
  }
  if (scopes.length > 0 && scope && !scopeInList(scope, scopes)) {
    fail("scope-enum", `scope must be one of [${scopes.map(quoted).join(", ")}]`);
  }
  return failures;
}

/**
 * One message through commitlint's lint (@commitlint/lint 21.3.0 lib/lint.js). `message` already
 * ends in the newline commitlint appends. Returns null when the message passes, else the header
 * as read and the failed rules.
 */
function lintMessage(message, commentChar, scopes) {
  // @commitlint/cli drops a message that is empty or whitespace only.
  if (message.trim() === "") return null;
  // The matchers see the message with only its end trimmed.
  const forMatchers = message.trimEnd();
  if (IGNORE_MATCHERS.some((matches) => matches(forMatchers))) return null;
  const commit = parseMessage(message, commentChar);
  // Nothing left to lint once comments and the scissors part are gone.
  if (commit.header === null && commit.body === null && commit.footer === null) return null;
  const failures = evaluateRules(commit, scopes);
  return failures.length === 0 ? null : { header: commit.header, failures };
}

/**
 * The comment string, as @commitlint/cli 21.3.0 (lib/cli.js) reads it: core.commentChar and
 * core.commentString are aliases and the last one set wins; empty or auto, in any letter case,
 * is #. When git fails or is missing, #.
 */
function gitCommentString() {
  const run = spawnSync("git", ["config", "--get-regexp", "^core\\.comment(char|string)$"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  if (run.error || run.status === null || run.status > 1) return "#";
  const last = run.stdout.split("\n").filter(Boolean).pop();
  const value = last === undefined ? undefined : last.replace(/^\S+ ?/, "");
  return !value || value.toLowerCase() === "auto" ? "#" : value;
}

/** The work tree's top folder, or the working directory when git cannot say. */
function topFolder() {
  const run = runGit(["rev-parse", "--show-toplevel"]);
  // Outside Windows a folder's name can end in a return.
  const end = process.platform === "win32" ? /\r?\n$/ : /\n$/;
  const top = run.error || run.status !== 0 ? "" : run.stdout.replace(end, "");
  return top === "" ? process.cwd() : top;
}

/** The most that is read of a file of the project's: 1 MB. */
const READ_LIMIT = 1024 * 1024;

/**
 * The bytes of a plain file, or of the one a link leads to. A branch can put anything under the file's
 * name. A pipe would keep this waiting, and a device or a huge file would fill the memory, so for those
 * it throws. What counts is what is read, because some files of the system tell no size.
 */
function readPlainFile(file) {
  if (!statSync(file).isFile()) throw new Error("is not a plain file");
  const from = openSync(file, "r");
  try {
    const bytes = Buffer.alloc(READ_LIMIT + 1);
    let length = 0;
    let read = -1;
    while (read !== 0 && length < bytes.length) {
      read = readSync(from, bytes, length, bytes.length - length, null);
      length += read;
    }
    if (length > READ_LIMIT) throw new Error("is larger than 1 MB");
    return bytes.subarray(0, length);
  } finally {
    closeSync(from);
  }
}

/** The most entries of a list in the settings, and many times what any project has. */
const MOST_ENTRIES = 10_000;

/** A list of non-empty strings, optionally with no entry twice. Null when it is one. */
function listFault(name, list, unique) {
  if (!Array.isArray(list)) return `${name} must be a list of strings`;
  if (list.length > MOST_ENTRIES) return `${name} has more than ${MOST_ENTRIES} entries`;
  for (let i = 0; i < list.length; i += 1) {
    if (typeof list[i] !== "string") return `${name} entry ${i + 1} is not a string`;
    if (list[i].length === 0) return `${name} entry ${i + 1} is an empty string`;
  }
  if (unique) {
    const seen = new Set();
    for (const entry of list) {
      if (seen.has(entry)) return `${name} lists ${JSON.stringify(entry)} more than once`;
      seen.add(entry);
    }
  }
  return null;
}

/**
 * The project's settings in .outputease-workflow/config.json at the top folder. Absent: no scope
 * list. Present, it must be a JSON object whose scopes, when given, is a list of non-empty
 * strings with no entry twice, and whose checks, when given, is a list of non-empty strings.
 * Neither has more than MOST_ENTRIES. Other keys are the project's own. Returns { scopes } or { fault }.
 */
function readWorkflowConfig(top) {
  const file = path.join(top, ".outputease-workflow", "config.json");
  let text;
  try {
    text = readPlainFile(file).toString("utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { scopes: [] };
    return { fault: error.code ? `cannot be read (${error.code})` : error.message };
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { fault: "is not valid JSON" };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { fault: "is not a JSON object" };
  }
  if (value.scopes !== undefined) {
    const fault = listFault("scopes", value.scopes, true);
    if (fault !== null) return { fault };
  }
  if (value.checks !== undefined) {
    const fault = listFault("checks", value.checks, false);
    if (fault !== null) return { fault };
  }
  return { scopes: value.scopes === undefined ? [] : value.scopes };
}

function usageError(lines) {
  say([...lines, ...USAGE]);
  return 2;
}

/** What a message has to look like, for somebody who has not seen this check before. */
const FORM = "`type: what changed`, for example `fix: correct the date`";

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** A number as a sentence has it. */
const inWords = (n) => WORDS[n] || String(n);

function reportBlocked(result) {
  const count = result.failures.length;
  const out = [
    `${CHECK_NAME}: this commit message is blocked`,
    `header: ${result.header === null ? "(none)" : result.header}`,
    ...result.failures.map((failure) => `  ${failure.message} [${failure.rule}]`),
    `Found ${inWords(count)} ${count === 1 ? "problem" : "problems"}.`,
    `To fix it, write the message as ${FORM}. The full rules are in /commit, a skill of your agent's, and the scopes this project allows, if it lists any, are in ${CONFIG_DISPLAY}.`,
  ];
  say(out);
}

/** Edit mode: one message file, as the commit-msg hook passes it. */
function checkMessageFile(file) {
  let text;
  try {
    text = readFileSync(path.resolve(file), "utf8");
  } catch (error) {
    return usageError([
      `${CHECK_NAME}: cannot read the message file ${quoted(file)} (${(error && error.code) || "read failed"})`,
    ]);
  }

  // The config is read before the message is looked at: a guard that cannot load its settings
  // fails, whatever the message.
  const config = readWorkflowConfig(topFolder());
  if ("fault" in config) {
    say([
      `${CHECK_NAME}: this commit is blocked, because the check cannot use its settings file.`,
      `${CONFIG_DISPLAY}: ${config.fault} [workflow-config]`,
      "Correct that file, then commit again.",
    ]);
    return 1;
  }

  // @commitlint/read appends a newline to the file's text.
  const message = `${text}\n`;
  if (message.trim() === "") return 0;
  const result = lintMessage(message, gitCommentString(), config.scopes);
  if (result === null) return 0;
  reportBlocked(result);
  return 1;
}

/** A range can hold many commits: read git's output whole rather than at Node's 1 MiB default. */
const GIT_OUTPUT_LIMIT = 1024 * 1024 * 1024;

/**
 * Run git in the working directory, keeping its exit status and what it printed. Its own words are not
 * translated, because some are read here.
 *
 * git goes by its bare name, unlike in setup.cjs, so on Windows a project's own git.exe can be the one that
 * runs. A branch that brings one can bring this file too, and the hook runs that by design.
 */
function runGit(args) {
  return spawnSync("git", args, {
    env: { ...process.env, LC_ALL: "C" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    maxBuffer: GIT_OUTPUT_LIMIT,
  });
}

/** Why a git run failed, in git's own words when it gave any. */
function gitFault(run) {
  if (run.error) {
    return run.error.code === "ENOENT" ? "git was not found on the PATH" : run.error.message;
  }
  const said = (run.stderr || "").split(/\r?\n/).find((line) => line.trim() !== "");
  return said === undefined ? `git exited with ${run.status}` : said.trim();
}

function cannotRun(lines) {
  say(lines);
  return 2;
}

/**
 * The range form's arguments: --from <ref> once, --to <ref> at most once, each also written as
 * --from=<ref>. A ref may not start with a dash, so no value reaches git as an option.
 * Returns { from, to } or { fault }.
 */
function parseRangeArgs(args) {
  const values = {};
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const equals = arg.indexOf("=");
    const name = arg.startsWith("--") && equals !== -1 ? arg.slice(0, equals) : arg;
    if (name !== "--from" && name !== "--to") {
      return {
        fault: arg.startsWith("-") ? `unknown option ${arg}` : `unexpected argument ${arg}`,
      };
    }
    if (values[name] !== undefined) return { fault: `${name} was given more than once` };
    let value;
    if (equals !== -1 && name !== arg) {
      value = arg.slice(equals + 1);
    } else {
      value = args[index + 1];
      index += 1;
    }
    if (value === undefined || value === "" || value.startsWith("-")) {
      return { fault: `${name} needs a ref` };
    }
    values[name] = value;
  }
  if (values["--from"] === undefined) return { fault: "--to needs --from" };
  return { from: values["--from"], to: values["--to"] };
}

function reportRangeBlocked(blocked, range) {
  const problems = blocked.reduce((sum, entry) => sum + entry.failures.length, 0);
  const out = [
    `${CHECK_NAME}: ${inWords(blocked.length)} ${blocked.length === 1 ? "commit message is" : "commit messages are"} blocked in ${range}`,
  ];
  for (const entry of blocked) {
    out.push(`${entry.sha} ${entry.header === null ? "(no header)" : entry.header}`);
    out.push(...entry.failures.map((failure) => `  ${failure.message} [${failure.rule}]`));
  }
  out.push(
    `Found ${inWords(problems)} ${problems === 1 ? "problem" : "problems"}.`,
    `To fix them, reword those commits as ${FORM} (the full rules are in /commit, a skill of your agent's), or edit the scope list in ${CONFIG_DISPLAY}.`,
  );
  say(out);
}

/**
 * Range mode, as @commitlint/cli 21.3.0 lints --from and --to (lib/cli.js, @commitlint/read
 * lib/read.js, @conventional-changelog/git-client 3.2.1 dist/GitClient.js): the commits in
 * <from>..<to>, merges included, with no comment or scissors line handling.
 */
function checkRange(args) {
  const parsed = parseRangeArgs(args);
  if ("fault" in parsed) return usageError([`${CHECK_NAME}: ${parsed.fault}`]);
  const { from, to } = parsed;

  // commitlint refuses the same string twice only when --to is given; --from alone means HEAD.
  if (to !== undefined && from === to) {
    return cannotRun([
      `${CHECK_NAME}: --from and --to are both ${from}, so the range holds no commit.`,
      `To check that one commit, use --from ${from}^ --to ${from}.`,
    ]);
  }
  const end = to === undefined ? "HEAD" : to;
  const range = `${from}..${end}`;
  const cannotRead = (run) =>
    cannotRun([
      `${CHECK_NAME}: git cannot read ${range}: ${gitFault(run)}`,
      "Check that both names are commits in this clone. If the clone is shallow, as in many CI jobs, fetch the full history first (git fetch --unshallow).",
    ]);

  const repository = runGit(["rev-parse", "--git-dir"]);
  if (repository.error || repository.status !== 0) {
    const fault = gitFault(repository);
    return cannotRun(
      (repository.stderr || "").includes("not a git repository (or any ")
        ? [
            `${CHECK_NAME}: not in a git repository (${fault}).`,
            "Run this check in the project's folder.",
          ]
        : [
            `${CHECK_NAME}: git could not work in this folder: ${fault}`,
            // As in a CI job that runs in a container.
            fault.includes("dubious ownership")
              ? "Another user owns this folder. Add it to git's safe.directory setting (git config --global --add safe.directory <folder>), then run this check again."
              : "Fix that, then run this check again.",
          ],
    );
  }

  // Without a merge base, git log reads only the commits that are present, so a shallow clone
  // would pass the commits it lacks unchecked. Exit 1 from git means no merge base.
  const base = runGit(["merge-base", from, end]);
  if (base.error || base.status !== 0) {
    if (!base.error && base.status === 1) {
      return cannotRun([
        `${CHECK_NAME}: ${from} and ${end} have no merge base, so ${range} cannot be read whole.`,
        "Either the clone is shallow, so fetch the full history (git fetch --unshallow), or the two share no history.",
      ]);
    }
    return cannotRead(base);
  }

  const config = readWorkflowConfig(topFolder());
  if ("fault" in config) {
    say([
      `${CHECK_NAME}: the commits were not checked, because the check cannot use its settings file.`,
      `${CONFIG_DISPLAY}: ${config.fault} [workflow-config]`,
      "Correct that file, then run this check again.",
    ]);
    return 1;
  }

  // Each commit is its short SHA, a newline, and its full message, ended by a NUL byte. A signature
  // shown through log.showSignature would print ahead of the SHA, so it is turned off.
  const log = runGit([
    "log",
    "-z",
    "--no-show-signature",
    "--format=%h%n%B",
    "--end-of-options",
    range,
  ]);
  if (log.error || log.status !== 0) {
    return cannotRead(log);
  }

  const blocked = [];
  for (const record of log.stdout.split("\0")) {
    if (record === "") continue;
    const newline = record.indexOf("\n");
    const sha = newline === -1 ? record : record.slice(0, newline);
    const body = newline === -1 ? "" : record.slice(newline + 1);
    // commitlint reads the messages as one stream split at the scissors line plus a newline, so a
    // stored line ending in that constant splits a message into parts, each linted on its own.
    for (const part of `${body}\n`.split(`${SCISSORS}\n`)) {
      if (part.trim() === "") continue;
      const result = lintMessage(part, null, config.scopes);
      if (result !== null) blocked.push({ sha, header: result.header, failures: result.failures });
    }
  }
  if (blocked.length === 0) return 0;
  reportRangeBlocked(blocked, range);
  return 1;
}

function isRangeArg(arg) {
  return arg === "--from" || arg === "--to" || arg.startsWith("--from=") || arg.startsWith("--to=");
}

function main(args) {
  if (args.length === 0) {
    return usageError([
      `${CHECK_NAME}: no message file was passed.`,
      "git passes the commit-msg hook the message file as its first argument. Under pre-commit,",
      "a top-level files: or exclude: setting in .pre-commit-config.yaml that filters out the",
      "message file is one cause: the hook then runs with no file.",
    ]);
  }
  if (args.some(isRangeArg)) return checkRange(args);
  const option = args.find((arg) => arg.startsWith("-"));
  if (option !== undefined) {
    return usageError([`${CHECK_NAME}: unknown option ${option}`]);
  }
  if (args.length > 1) {
    return usageError([
      `${CHECK_NAME}: expected one message file, got ${inWords(args.length)} arguments`,
    ]);
  }
  return checkMessageFile(args[0]);
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  say([
    `${CHECK_NAME}: the check could not run, so nothing was checked and a commit is blocked: ${error && error.message ? error.message : String(error)}`,
    "Fix that, then try again.",
  ]);
  process.exitCode = 2;
}
