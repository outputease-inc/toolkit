/**
 * JSON without its comments, as OpenCode reads it. What counts the costly parts of a text (`costOf`) and what
 * parses it both go by this: a quote or a bracket in a comment would hide what comes after it from a count that
 * does not know the comment. It is no pattern, since a file can be made so that one takes the square of the time.
 */
export function withoutComments(text: string): string {
  const kept: string[] = [];
  let from = 0;
  let at = 0;
  while (at < text.length) {
    const start = at++;
    if (text[start] === '"') {
      while (at < text.length && text[at] !== '"') at += text[at] === "\\" ? 2 : 1;
      at++;
    } else if (text[start] === "/" && (text[at] === "/" || text[at] === "*")) {
      kept.push(text.slice(from, start));
      from = text[at] === "/" ? lineEndAfter(text, at) : endOfBlock(text, at + 1);
      at = from;
    }
  }
  return kept.length === 0 ? text : kept.join("") + text.slice(from);
}

/** What ends a line for OpenCode. U+2028 does not, so it is a part of the comment. */
const LINE_END = /[\n\r]/g;

function lineEndAfter(text: string, at: number): number {
  LINE_END.lastIndex = at;
  return LINE_END.exec(text)?.index ?? text.length;
}

function endOfBlock(text: string, at: number): number {
  const end = text.indexOf("*/", at);
  return end < 0 ? text.length : end + 2;
}
