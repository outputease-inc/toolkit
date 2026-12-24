import { chmodSync, statSync } from "node:fs";

/** The one bit of a file's permissions that git keeps: whether its owner can start it. */
export const OWNER_CAN_START = 0o100;

/** Whether the file at `path` can be started as it is, such as a script with a `#!` line. Windows has no such bit. */
export const isExecutable = (path: string): boolean =>
  process.platform !== "win32" && (statSync(path).mode & OWNER_CAN_START) !== 0;

/** Makes the file at `path` one that its owner can start. Its other permissions stay as they are. */
export function makeExecutable(path: string): void {
  if (process.platform === "win32" || isExecutable(path)) return;
  chmodSync(path, (statSync(path).mode & 0o777) | OWNER_CAN_START);
}
