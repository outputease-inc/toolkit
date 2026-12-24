---
name: new-component
description: Scaffold a new UI component where this project keeps its components, in its own framework and style. Classifies type, finds the folder, invokes design review, and creates the file with its test. Use when user asks to "add a button", "create a card", "build a modal", or any new visual element. Trigger for any new UI component creation.
---

# New Component

Scaffold a new UI component where this project keeps its components, in its own framework and style.

## Usage

Invoke with `/new-component <ComponentName>`

Where `<ComponentName>` is the PascalCase name of the component.

## When to Use

- When adding a new UI component to the project
- When a feature requires a reusable visual element
- When extracting an inline element into a standalone component

## Do NOT Use When

- Creating non-visual utilities, hooks, or services (just create the file directly)
- The component already exists (extend or modify the existing one instead)
- Building a page/route layout (use the framework's own conventions)
- The project has no UI framework, as in a CLI or a library of functions

## Procedure

### Step 1: Find the Place and the Framework

Settle the kind, the folder and the framework before you write anything.

**The kind**, which the request mostly says:

- **UI primitive**: reusable and generic, such as a button or a card
- **Shared component**: used by several features or apps
- **Feature component**: belongs to one feature or one app

**The folder.** Look for the components that the project has:

```
Glob: **/components/**/*.{tsx,jsx,astro,vue,svelte}
```

Leave out `node_modules`, where some packages keep components of their own, and the build folders.

1. **In a workspace, choose the package first.** A workspace has `workspaces` in the root
   `package.json` (bun, npm, yarn) or a `packages` list in `pnpm-workspace.yaml` (pnpm). The root can
   be above the folder that you work in. A component for several apps goes in the shared UI package, when
   there is one. A component for one app goes in that app.
2. **The package has components:** use the folder that holds the same kind. When the glob finds none,
   see where the pages import theirs from: the folder can have another name.
3. **The package has no component yet:** make a `components/` folder where the package's `lint` or
   `check` script looks, or neither will ever see the new file:

| The script checks | Folder |
|---|---|
| `./app` | `app/components/` |
| `./src` | `src/components/` |
| the whole package | `src/components/` when there is a `src/` folder, else `components/` |

Use AskUserQuestion only when this leaves a choice, such as which app, or where a component for several
apps goes in a workspace with no shared UI package.

**The framework.** The components that the package has settle it. Where there are none, read
`dependencies`, `peerDependencies` and `devDependencies` in its `package.json`. A SvelteKit app has
`svelte` in the last one:

| It has | File |
|---|---|
| `react` | `.tsx`, or `.jsx` in a project without TypeScript |
| `astro`, without `react` | `.astro`, with the props in the frontmatter |
| `vue` | `.vue` |
| `svelte` | `.svelte` |

- With `astro` and `react` both, use the kind of file that the components beside it have, else `.tsx`.
- With another UI framework, use the kind of file that its components have.
- With no UI framework, as in a CLI or a library of functions, say so and stop.

### Step 2: Design Review

If the `/frontend-design` skill is available (installed via plugin), invoke it to design the component. Provide it with:
- Component name and purpose
- Where it will be used
- Any design requirements from the user

If `/frontend-design` is not available, ask the user directly for design requirements (variants, sizing, colors, responsive behavior) before proceeding.

### Step 3: Check Existing Components

Before creating, look for a similar component in the folder from Step 1, and in the shared UI package
when there is one.

If a similar component exists, ask the user whether to extend the existing one or create a new one.

### Step 4: Create Component File

Based on the design output, create the component in the folder from Step 1.

The components that are there already win on style: how files are named and exported, how props are
typed, how classes are written. Where there are none yet, name the file after the component in
PascalCase and start from one of these.

React, `StatusBadge.tsx`:

```tsx
interface StatusBadgeProps {
  label: string;
}

export function StatusBadge({ label }: StatusBadgeProps) {
  return <span>{label}</span>;
}
```

Astro, `StatusBadge.astro`:

```astro
---
interface Props {
  label: string;
}

const { label } = Astro.props;
---

<span>{label}</span>
```

Biome reads the code of an `.astro`, `.vue` or `.svelte` file and not the markup. When its check calls
an import or a variable unused that the markup uses, keep it: without it the page breaks. What is
missing then is an entry in the `overrides` of `biome.json` that turns `noUnusedImports`,
`noUnusedVariables` and `useImportType` off for that kind of file, such as `**/*.astro`. Offer to add it.

**Conventions to follow:**
- Import ordering: external -> internal -> types
- Put `"use client"` only in a framework with Server Components, such as Next.js, and only when the
  component uses hooks, event handlers, or browser APIs
- Use Tailwind classes only when `package.json` has `tailwindcss`
- Use the project's own color and spacing tokens, never a hardcoded hex value
- For conditional classes, use the project's own class helper when it has one (search for `clsx` or
  `twMerge`), otherwise a plain `className`. Never add a package for this unasked

### Step 5: Export Component

When that folder or its package has a barrel file (`index.ts`) that lists the components, add the new one
the way the others are listed. Never create one.

### Step 6: Create Co-Located Test

Write the test next to the component the way `/gen-test` does, with the project's own runner, and run it.

- Render through what is installed: the project's testing library, or `react-dom/server`, which comes
  with React DOM.
- Check what a visitor gets: the text, the element or role, the accessible name, and each variant.
- `react-dom/server` shows the first render only. When the component reacts to a click or a key, say
  that this part has no test.
- When nothing in the project can render the component, as with `.astro` files in a new project, say so
  and leave the test out.
- Never add a test runner or a testing library unasked.

## Output Format

```
## Component Created

**Name**: ComponentName
**Path**: [the path that you chose]
**Type**: UI primitive / Shared / Feature
**Client-Side**: Yes/No, where the framework has Server Components
**Test**: [the path and how many tests passed, or why there is none]

### Props
| Prop | Type | Default | Description |
|------|------|---------|-------------|

### Usage
[the import line, with the kind of path that the project's other files use]
```

## Related Skills

- **gen-test** — How Step 6 finds the runner, its import line and the command for one file
- **a11y-review** — Run after creating a component to validate WCAG 2.1 AA compliance
- **`/frontend-design`** — Automatically invoked during Step 2 for design decisions

## Notes

- Check existing components before creating new ones
- All components must be accessible (keyboard navigable, proper ARIA)
