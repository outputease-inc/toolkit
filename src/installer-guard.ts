/**
 * "1" while this package's own tests run, and in what they start. Their setup sets it
 * (`src/__tests__/setup.ts`), and nothing else does. `bin/_launcher.cjs` reads it too, and spells it
 * out, because it can import no TypeScript.
 */
export const NO_INSTALLER = "OE_TEST_NO_INSTALLER";

const refusals: string[] = [];

/** What was refused in this process since the last call. The tests' setup asks after each test. */
export const takeRefusals = (): string[] => refusals.splice(0);

/**
 * The first line of every function that puts a program on this machine, or runs one that was put there.
 * A test that gets this far has no stand-in for it, and would change the machine that it runs on.
 */
export function refuseInTests(installer: string): void {
  if (process.env[NO_INSTALLER] !== "1") return;
  const refusal = `a test reached a real installer: ${installer}. Give it a stand-in.`;
  refusals.push(refusal);
  // For a command that catches this and goes on, as `init` does: it still ends as a failure.
  process.exitCode = 1;
  throw new Error(refusal);
}
