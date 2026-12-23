/**
 * Values from a project, as they go to the user's terminal (spec 016, research L66).
 *
 * A cloned repository chooses the names of its folders, its ignore patterns and what its record says.
 * A control character in one of them can rewrite what the user has read above it, one that turns the
 * direction of the text can hide what it says, and the user is asked to copy commands from there.
 */

/** Control characters, whatever else can break a line, and what turns the direction of a text. */
const UNSEEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/gu;

/**
 * One line of text with each of those as its code, `\u001b`, its line breaks too. What a user has to
 * read is unchanged. `setup.cjs` has this for its own messages too, as it can import nothing, with one
 * character more, for a log in CI.
 */
export function printable(line: string): string {
  return line.replace(UNSEEN, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/**
 * A value of the project's inside a sentence, which without quotes could go on as the message does. It
 * has none of its own, so its end can be seen. `setup.cjs` has a copy of this one too (research L74).
 */
export function quoted(value: string): string {
  return `"${value.replaceAll('"', "\\u0022")}"`;
}

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** A number as a sentence has it. `commit-msg.cjs` has a copy, because it can import nothing. */
export const inWords = (n: number): string => WORDS[n] ?? String(n);

/**
 * The text of these lines. Every message with a value of the project's in it is put together here,
 * because it is the last place where a line break in a value can be told from one between two lines.
 */
export function asLines(lines: readonly string[]): string {
  return lines.map(printable).join("\n");
}

/**
 * A folder's name as one word of a command, in which nothing runs or expands. A name of letters,
 * digits, spaces and plain marks is in double quotes, the only ones that cmd knows.
 *
 * A name that `printable` would change, so that the command would mean another folder, is spelled out
 * in the codes of `printf`, and so is one that quotes do not hold everywhere: `'` ends them, for which
 * PowerShell takes the curly ones too, cmd goes on after `&`, `|`, `<` and `>`, and in a message a
 * backtick ends the command. The slash is for a line break at the end, which `$( )` would drop.
 */
export function folderWord(name: string): string {
  if (/^[\w@%+=:,./-]+$/.test(name)) return name;
  if (/^[\p{Lu}\p{Ll}\p{Lo}\p{M}\p{N} _@%+=:,./~()-]+$/u.test(name)) return `"${name}"`;
  if (printable(name) === name && !/['\u2018-\u201b&|<>`]/.test(name)) return `'${name}'`;
  const codes = Array.from(Buffer.from(`${name}/`), (byte) => {
    const char = String.fromCharCode(byte);
    return /[\w./]/.test(char) ? char : `\\0${byte.toString(8).padStart(3, "0")}`;
  });
  return `"$(printf %b '${codes.join("")}')"`;
}
