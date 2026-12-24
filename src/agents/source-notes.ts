import {
  gitFaultMessage,
  ignoredCopiesMessage,
  ignoredMessage,
  unfollowedMessage,
} from "./extra-files";
import type { GenerateResult } from "./generate";
import { inlineTokensMessage, lostVariablesMessage } from "./server-notes";

/** What `generate` found in the source that does not get to an agent, or should not be there. */
export type SourceNotes = Pick<GenerateResult, "notCopied" | "gitFault" | "lost" | "tokens">;

/** The files of the project follow the source all the same, so none of these is a failure. */
export interface SourceNote {
  text: string;
  /** Nothing asks for a change: it is about what git ignores, which is this user's own. */
  isMinor?: true;
}

/** What a command says once it has generated from the source, one text for each kind of note. */
export function sourceNotes({ notCopied, gitFault, lost, tokens }: SourceNotes): SourceNote[] {
  const { linked, ignored, ignoredCopies } = notCopied;
  return [
    ...(linked.length > 0 ? [{ text: unfollowedMessage(linked) }] : []),
    ...(ignoredCopies.length > 0 ? [{ text: ignoredCopiesMessage(ignoredCopies) }] : []),
    ...(tokens.length > 0 ? [{ text: inlineTokensMessage(tokens) }] : []),
    ...(ignored.length > 0 ? [{ text: ignoredMessage(ignored), isMinor: true as const }] : []),
    ...(gitFault !== null ? [{ text: gitFaultMessage(gitFault) }] : []),
    ...(lost.length > 0 ? [{ text: lostVariablesMessage(lost) }] : []),
  ];
}
