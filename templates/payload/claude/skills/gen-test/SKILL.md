---
name: gen-test
description: "Write tests for a module with the project's own test runner and conventions, through the test-writer agent. Use after adding a function or module, after fixing a bug, before a pull request, or when the user says \"add tests\", \"test this\" or \"needs coverage\"."
---

# Generate Tests

Write tests for a given module with the test runner this project already uses.

## Usage

Invoke with `/gen-test <module-path>`

Examples:
- `/gen-test src/lib/validators.ts`
- `/gen-test src/lib/fetch-client.ts`
- `/gen-test src/services/user-service.ts`

## When to Use

- After implementing a new module or function that needs test coverage
- When asked to add tests to existing code
- Before PR submission to ensure test coverage
- After fixing a bug (write regression test)

## Do NOT Use When

- Writing E2E tests for full user flows — invoke test-writer agent directly with E2E scope
- The module already has comprehensive tests — extend manually or use test-writer agent
- Testing third-party library behavior
- The target file has no testable exports (pure type files, config-only)

## Procedure

### Step 1: Validate Target

1. Verify `<module-path>` exists using Glob
2. Read the source file to understand its exports and logic
3. If the path is ambiguous, search the whole project outside `node_modules`: `Glob: **/<filename>*`
4. If the file has no testable exports (only type exports, only re-exports), inform the user and stop

### Step 2: Find the Runner

Read the `test` script of the nearest `package.json` at or above the module. When that script only
hands over to a workspace runner (`turbo run test`), read the script of the package that owns the
module.

Then read the imports of the nearest existing tests. They win on style: the import line, `test()` or
`it()`, how a test is named, and where test files go.

| The script has | Import line | One file |
|---|---|---|
| `bun test` | `import { describe, expect, test } from "bun:test";` | `bun test <file>` |
| `vitest` | `import { describe, expect, test } from "vitest";` | the test script, with the path |
| `jest` | none, it has globals; or the import that the existing tests use | the test script, with `--runTestsByPath` and the path |
| `node --test` | `import { describe, test } from "node:test";` and `import assert from "node:assert/strict";` | `node --test <file>` |

Keep the flags and the environment variables that the script sets. For another runner, take the import
and the command from the project's own tests and script.

The test script with a path, for each package manager. The lockfile says which one the project uses:

| Package manager | One file |
|---|---|
| bun | `bun run test <file>` |
| npm | `npm run test -- <file>` |
| pnpm | `pnpm run test <file>` |
| yarn | `yarn test <file>` |

- Put the path in quotes: a route folder can have brackets, parentheses or blanks in its name.
- Jest and `node --test` read a path as a pattern, so `app/[slug]/page.test.js` does not match itself.
  Jest has `--runTestsByPath` for that. `node --test` runs 0 tests then and still ends without an error,
  so where the path has brackets, use `node "<file>"`. It runs the tests in that file too.
- When the script is a bare `vitest`, add `--run` before the path, or it can wait for changes and never
  end.
- In a workspace package, run the script in that package's folder. `<file>` is then the path from
  that folder: `bun test --cwd <folder> <file>`, or `npm run test --prefix <folder> -- <file>`.
  For pnpm, for yarn, and for a bun script with another runner, go through the root's test script
  where it is `turbo run test`: `pnpm run test --filter=./<folder> -- <file>`,
  `yarn test --filter=./<folder> -- <file>` or `bun run test --filter=./<folder> -- <file>`. In any
  other workspace, take the directory flag from `/dev-check`'s table, which stands before the
  script's name.
- With no test script and no tests, ask the user which runner to use.
- Never add a test runner or a testing library unasked.

### Step 3: Check for Existing Tests

Search for tests of this module in every shape the project uses, next to the source and in a folder
of their own:
```
Glob: <directory>/<name>.{test,spec}.*
Glob: <directory>/__tests__/<name>.{test,spec}.*
Glob: **/{__tests__,tests}/**/<name>.{test,spec}.*
```

If a test file exists:
- Read it and summarize existing coverage
- Ask: extend existing tests, or regenerate from scratch?
- If extending, note the existing test structure for the agent

### Step 4: Classify Test Type

| Source Content | Test Type |
|---|---|
| Pure functions, utilities, validators | Unit tests |
| React components (`.tsx` with JSX) | Component tests |
| Hooks (`use*.ts`) | Hook tests |
| Zod/Drizzle schema definitions | Validation tests |
| API client functions | Integration tests |

### Step 5: Delegate to test-writer Agent

Invoke the `test-writer` agent with a focused prompt including:
- Module path and key exports
- The runner, the import line and the one-file command from Step 2
- Where this project keeps its tests, and coverage notes (if any) from Step 3
- Test type classification from Step 4
- Focus areas: edge cases, error paths, happy paths

Let the agent create the test file and run the tests.

If the test-writer agent is unavailable, write the test file directly, in the style of the existing tests. Where the project has no style of its own, use `test()` not `it()`, arrow notation in test names (`"scenario -> expected"`), and a test file next to the source. Cover edge cases, error paths, and happy paths.

### Step 6: Verify Tests Pass

1. Confirm the test file was created at the expected path
2. Run the one-file command from Step 2
3. All tests must pass, and the count must include the new ones: 0 tests is not a pass. Fix any
   failures before completing
4. If the runner cannot load a component test, a setting or a package is missing. Say which one, and
   ask before adding it. From Vite 8 on, Vitest has two such settings in `vitest.config.ts`:
   - `oxc: { jsx: { runtime: "automatic" } }`, where it stops at the JSX because `tsconfig.json` has
     `"jsx": "preserve"`. From Next.js 16 on, correct that value instead: Next.js needs `react-jsx`,
     and `next typegen` writes it
   - `resolve: { tsconfigPaths: true }`, where it cannot find an import that starts with `@/`. Such a
     name comes from `paths` in `tsconfig.json`, which Vitest does not read by itself

## Output Format

```
## Tests Generated: [module name]

**Source**: [module-path]
**Test file**: [test-file-path]
**Test type**: Unit | Component | Hook | Validation | Integration
**Tests written**: [count]

### Coverage
- [list of functions/scenarios tested]

### Skipped
- [any exports intentionally not tested, with reason]
```

## Related Skills

- **new-component** — Use gen-test after scaffolding a new component to add tests
- **a11y-review** — After generating component tests, run a11y-review for accessibility

## Notes

- The test-writer agent handles the conventions: the project's own, or else `test()` not `it()` and arrow notation
- This skill adds orchestration: validation, finding the runner, dedup checking, classification, verification
- For bulk test generation across multiple files, invoke the test-writer agent directly
- Tests go next to the source (`<source>.test.ts` beside `<source>.ts`), unless the project keeps them elsewhere
