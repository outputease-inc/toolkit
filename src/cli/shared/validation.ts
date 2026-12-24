import { printable } from "../../workflow/printable";

/**
 * Project-name validation shared by the interactive prompt and the programmatic
 * `runInit` entry point, so a name accepted at the prompt can never be rejected
 * later (single source of truth).
 *
 * Accepts a bare npm name (`foo-bar`) or a scoped name (`@scope/name`). Bare
 * slashes and parent-directory segments (`..`) are rejected to block path
 * traversal via the project name.
 */
export const SAFE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

export function isValidProjectName(name: string): boolean {
  return SAFE_NAME.test(name) && !name.includes("..");
}

export const INVALID_NAME_MESSAGE =
  "Must be a valid npm package name (lowercase alphanumerics, hyphens, dots, underscores, or @scope/name).";

/** The names Windows keeps for its devices, with an extension or without one. */
const WINDOWS_DEVICE =
  /^(?:con(?:in\$|out\$)?|prn|aux|nul|(?:com|lpt)[1-9\u00b9\u00b2\u00b3]) *(?:\.|$)/i;

/**
 * Whether `name` is one folder's name, below the current folder, that every machine can have: a
 * project with only the workflow is no npm package, and its folder's name goes nowhere else.
 *
 * It is about the name as the user typed it. Windows drops a dot or a space at the end, so such a name
 * is another one there, and other commands read a dash at the start as a flag.
 */
export function isSafeFolderName(name: string): boolean {
  return (
    name !== "" &&
    !/^[-\s]|[/\\<>:"|?*]|[.\s]$/.test(name) &&
    !WINDOWS_DEVICE.test(name) &&
    printable(name) === name
  );
}

export const UNSAFE_FOLDER_NAME_MESSAGE =
  "Give one folder's name, such as My_Project. It can have letters, digits, spaces, dots, hyphens, and underscores, but no hyphen or space at the start, no dot or space at the end, and none of / \\ < > : \" | ? *. Windows keeps names such as con and nul for itself. To set up the folder you are in, run `outputease workflow`, and for one elsewhere, add its path.";
