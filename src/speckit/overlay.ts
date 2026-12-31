import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isInProject } from "../scaffold/writer";
import { SPECKIT_REF } from "./pin";
import { hasPresetFor } from "./records";

/**
 * Post-fetch overlay: re-applies OutputEase's archive-aware feature numbering
 * to the spec-kit scripts that `specify init` (and `specify extension add git`)
 * write into a project.
 *
 * The toolkit ships no spec-kit script body. Only the OE-authored lines in the
 * rules below travel, injected by anchor into the freshly fetched vanilla file.
 * Anchors face exactly `SPECKIT_REF` (see `./pin`); a cosmetic upstream reflow
 * is expected to break them, which is why every failure shape is loud.
 */

/** One anchored sub-edit. Edits inside a rule are applied in array order. */
export interface OverlayEdit {
  /** Must match exactly `expect` times in the vanilla file. */
  anchor: RegExp;
  /** 1 for inserts, 3 for the git-extension call-site swaps. */
  expect: number;
  /** Replacement text for the matched region. */
  apply: (m: RegExpMatchArray) => string;
}

export interface OverlayRule {
  /** Project-relative path, POSIX separators. */
  file: string;
  /**
   * Governs the *absent file* case ONLY. It never relaxes a file that is
   * present but unpatchable — that is always a hard failure.
   */
  required: boolean;
  /** Already-applied detector; drives idempotency and post-write verification. */
  probe: RegExp;
  edits: OverlayEdit[];
  /**
   * Gate evaluated before anything else, absent file included. When it returns false both
   * walkers record a `skipped` result and touch nothing. Omitted means the rule always applies.
   */
  appliesTo?: (projectDir: string) => boolean;
  /** Spec-kit's name for the command in the file. A preset can have a text of its own for it. */
  command?: string;
}

/** An edit's anchor did not match the expected number of times. */
export class OverlayAnchorError extends Error {
  constructor(
    readonly file: string,
    readonly editIndex: number,
    readonly expected: number,
    readonly found: number,
  ) {
    super(
      `anchor not found in ${file} (edit ${editIndex}: expected ${expected} match(es), found ${found})`,
    );
    this.name = "OverlayAnchorError";
  }
}

/** Every edit applied, but the probe still does not match. */
export class OverlayVerifyError extends Error {
  constructor(readonly file: string) {
    super(`overlay applied to ${file} but the probe did not match afterwards`);
    this.name = "OverlayVerifyError";
  }
}

/** Fresh global clone, so `lastIndex` never leaks between calls. */
function globalize(re: RegExp): RegExp {
  return new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
}

/** Count non-overlapping matches of `re` in `source`. */
export function countMatches(source: string, re: RegExp): number {
  return [...source.matchAll(globalize(re))].length;
}

/**
 * Apply one rule to file text. Pure — no I/O.
 *
 * Splices with slice/concat rather than `String.prototype.replace`, so `$&`,
 * `$1`, `$$` and the bash `$(...)` / `$((...))` payloads are never
 * reinterpreted as replacement patterns.
 */
export function applyOverlay(source: string, rule: OverlayRule): string {
  if (countMatches(source, rule.probe) > 0) return source;

  let out = source;
  for (const [index, edit] of rule.edits.entries()) {
    const matches = [...out.matchAll(globalize(edit.anchor))];
    if (matches.length !== edit.expect) {
      throw new OverlayAnchorError(rule.file, index, edit.expect, matches.length);
    }
    let next = "";
    let cursor = 0;
    for (const match of matches) {
      const start = match.index ?? 0;
      next += out.slice(cursor, start) + edit.apply(match);
      cursor = start + match[0].length;
    }
    out = next + out.slice(cursor);
  }

  if (countMatches(out, rule.probe) === 0) {
    throw new OverlayVerifyError(rule.file);
  }
  return out;
}

/**
 * R1 — core bash. Calls upstream's own `get_highest_from_specs` and `spec_prefix_exists` a second
 * time, against `archive/specs/`; it never duplicates upstream's scan body. Every anchor matches once
 * in vanilla v1.5.1.
 *
 * Three sites, because an explicit `--number` is only a wish there: upstream takes another number where
 * `specs/` has that one. Edit 0 is the next free number. Edit 1 makes a number that only
 * `archive/specs/` has count as taken too. Edit 2 is the new number that upstream then looks for.
 */
export const R1_CORE_BASH: OverlayRule = {
  file: ".specify/scripts/bash/create-new-feature.sh",
  // `specify init --script sh` writes bash only and `--script ps` writes
  // powershell only, so exactly one of R1/R2 exists in any real project.
  // Absence is therefore normal; a PRESENT-but-unpatchable file is not, and
  // that case fails loud regardless of this flag.
  required: false,
  probe: /^ {8}HIGHEST_ARCHIVED=\$\(get_highest_from_specs "\$REPO_ROOT\/archive\/specs"\)$/m,
  edits: [
    {
      anchor: /^ {8}HIGHEST=\$\(get_highest_from_specs "\$SPECS_DIR"\)$/m,
      expect: 1,
      apply: (m) =>
        [
          "        # LOCAL PATCH (archive-aware numbering): finished specs move to",
          "        # archive/specs/, so the scan must cover both trees or archived numbers",
          "        # get reused. Diverges from upstream spec-kit -- reapply after upgrades;",
          "        # guarded by packages/toolkit/src/__tests__/speckit-numbering.test.ts.",
          "        # Keep in parity with the PowerShell twin.",
          m[0],
          '        HIGHEST_ARCHIVED=$(get_highest_from_specs "$REPO_ROOT/archive/specs")',
          '        if [ "$HIGHEST_ARCHIVED" -gt "$HIGHEST" ]; then',
          "            HIGHEST=$HIGHEST_ARCHIVED",
          "        fi",
        ].join("\n"),
    },
    {
      anchor: /^ {12}spec_prefix_exists "\$SPECS_DIR" "\$FEATURE_NUM" && SPEC_CONFLICT=true$/m,
      expect: 1,
      apply: (m) =>
        [
          m[0],
          "            # LOCAL PATCH (archive-aware numbering): an archived number is taken too.",
          '            spec_prefix_exists "$REPO_ROOT/archive/specs" "$FEATURE_NUM" && SPEC_CONFLICT=true',
        ].join("\n"),
    },
    {
      anchor: /^ {12}HIGHEST=\$\(get_highest_from_specs "\$SPECS_DIR"\)$/m,
      expect: 1,
      apply: (m) =>
        [
          "            # LOCAL PATCH (archive-aware numbering): the SPEC_CONFLICT renumbering",
          "            # re-scans specs/, so it must fold in archive/specs/ as the patch above does.",
          m[0],
          '            HIGHEST_ARCHIVED=$(get_highest_from_specs "$REPO_ROOT/archive/specs")',
          '            if [ "$HIGHEST_ARCHIVED" -gt "$HIGHEST" ]; then',
          "                HIGHEST=$HIGHEST_ARCHIVED",
          "            fi",
        ].join("\n"),
    },
  ],
};

/**
 * R2 — core powershell, with the same three sites as R1, in the same order, and one that bash does not
 * need: only here does upstream look for `specs/` before it asks whether a number is taken. NOTE: the first comment
 * payload carries a real em-dash (U+2014), matching the live patched file byte for byte. Do not
 * replace it with `--`; the equivalence test in overlay.test.ts will fail.
 *
 * Upstream's two scans of `specs/` are one and the same line, so the anchors are the lines that follow
 * them: each reads `$highestNumber` next, and occurs once in vanilla v1.5.1.
 *
 * The probe is the line that this rule also wrote at v0.12.3. So `speckit verify` still knows the script
 * of a project that was not refreshed since.
 */
export const R2_CORE_PWSH: OverlayRule = {
  file: ".specify/scripts/powershell/create-new-feature.ps1",
  required: false,
  probe:
    /^ {8}\$highestArchived = Get-HighestNumberFromSpecs -SpecsDir \(Join-Path \$repoRoot 'archive\/specs'\)$/m,
  edits: [
    {
      anchor: /^ {8}if \(\$highestNumber -eq \[long\]::MaxValue\) \{$/m,
      expect: 1,
      apply: (m) =>
        [
          "        # LOCAL PATCH (archive-aware numbering): finished specs move to",
          "        # archive/specs/, so the scan must cover both trees or archived numbers",
          "        # get reused. Diverges from upstream spec-kit — reapply after upgrades;",
          "        # guarded by packages/toolkit/src/__tests__/speckit-numbering.test.ts.",
          "        $highestArchived = Get-HighestNumberFromSpecs -SpecsDir (Join-Path $repoRoot 'archive/specs')",
          "        $highestNumber = [Math]::Max($highestNumber, $highestArchived)",
          m[0],
        ].join("\n"),
    },
    {
      anchor:
        /^ {4}if \(\$hasNumber -and \(Test-Path -LiteralPath \$specsDir -PathType Container\)\) \{$/m,
      expect: 1,
      apply: () =>
        [
          "    # LOCAL PATCH (archive-aware numbering): also without specs/, which a clone lacks",
          "    # where every spec is archived. Upstream looks for that folder first.",
          "    if ($hasNumber) {",
        ].join("\n"),
    },
    {
      anchor:
        /^ {12}\$specConflict = Test-SpecPrefixInUse -SpecsDir \$specsDir -FeatureNum \$featureNum$/m,
      expect: 1,
      apply: (m) =>
        [
          m[0],
          "            # LOCAL PATCH (archive-aware numbering): an archived number is taken too.",
          "            $specConflict = $specConflict -or (Test-SpecPrefixInUse -SpecsDir (Join-Path $repoRoot 'archive/specs') -FeatureNum $featureNum)",
        ].join("\n"),
    },
    {
      anchor: /^ {8}\$resolvedNumber = \$highestNumber$/m,
      expect: 1,
      apply: (m) =>
        [
          "        # LOCAL PATCH (archive-aware numbering): this renumbering re-scans specs/,",
          "        # so it must fold in archive/specs/ as the patch above does.",
          "        $highestNumber = [Math]::Max($highestNumber, (Get-HighestNumberFromSpecs -SpecsDir (Join-Path $repoRoot 'archive/specs')))",
          m[0],
        ].join("\n"),
    },
  ],
};

/**
 * R3 — git-extension bash (the path /speckit-specify actually exercises via
 * its before_specify hook). Two edits, and the ORDER MATTERS: the call-site
 * swap runs first, because the wrapper inserted by edit 1 itself calls
 * `get_highest_from_specs`. Insert-first would make edit 0 see 4 matches
 * instead of 3 (loud failure) — and if it somehow did not, the wrapper would
 * recurse forever. Anchors verified: 3 call sites, 1 insert point.
 */
export const R3_EXT_BASH: OverlayRule = {
  file: ".specify/extensions/git/scripts/bash/create-new-feature-branch.sh",
  // The git extension is opt-in (`specify extension add git`), so absence is
  // routine. Present-but-unpatchable still fails loud.
  required: false,
  probe: /^get_highest_from_all_specs\(\) \{$/m,
  edits: [
    {
      anchor: /\$\(get_highest_from_specs "\$(?:specs_dir|SPECS_DIR)"\)/g,
      expect: 3,
      apply: (m) => m[0].replace("get_highest_from_specs", "get_highest_from_all_specs"),
    },
    {
      anchor: /^# Function to get highest number from git branches$/m,
      expect: 1,
      apply: (m) =>
        [
          "# LOCAL PATCH (archive-aware numbering): finished specs move to archive/specs/,",
          "# so the scan must cover both trees or archived numbers get reused. Diverges",
          "# from upstream spec-kit -- reapply after upgrades; guarded by",
          "# packages/toolkit/src/__tests__/speckit-numbering.test.ts.",
          "# Keep in parity with the PowerShell twin and the core create-new-feature.sh.",
          "get_highest_from_all_specs() {",
          '    local specs_dir="$1"',
          '    local highest=$(get_highest_from_specs "$specs_dir")',
          '    local archived=$(get_highest_from_specs "$(dirname "$specs_dir")/archive/specs")',
          '    if [ "$archived" -gt "$highest" ]; then',
          "        highest=$archived",
          "    fi",
          '    echo "$highest"',
          "}",
          "",
          m[0],
        ].join("\n"),
    },
  ],
};

/**
 * R4 — git-extension powershell. Same swap-then-insert ordering as R3; the
 * wrapper body contains two `Get-HighestNumberFromSpecs -SpecsDir` calls, so
 * insert-first would make edit 0 see 5 matches instead of 3.
 * Anchors verified: 3 call sites, 1 insert point.
 */
export const R4_EXT_PWSH: OverlayRule = {
  file: ".specify/extensions/git/scripts/powershell/create-new-feature-branch.ps1",
  required: false,
  probe: /^function Get-HighestNumberFromAllSpecs \{$/m,
  edits: [
    {
      anchor: /Get-HighestNumberFromSpecs -SpecsDir/g,
      expect: 3,
      apply: (m) => m[0].replace("Get-HighestNumberFromSpecs", "Get-HighestNumberFromAllSpecs"),
    },
    {
      anchor: /^function Get-HighestNumberFromNames \{$/m,
      expect: 1,
      apply: (m) =>
        [
          "# LOCAL PATCH (archive-aware numbering): finished specs move to archive/specs/,",
          "# so the scan must cover both trees or archived numbers get reused. Diverges",
          "# from upstream spec-kit -- reapply after upgrades; guarded by",
          "# packages/toolkit/src/__tests__/speckit-numbering.test.ts.",
          "# Keep in parity with the bash twin and the core create-new-feature.ps1.",
          "function Get-HighestNumberFromAllSpecs {",
          "    param([string]$SpecsDir)",
          "",
          "    $highestActive = Get-HighestNumberFromSpecs -SpecsDir $SpecsDir",
          "    $archiveDir = Join-Path (Split-Path -Parent $SpecsDir) 'archive/specs'",
          "    $highestArchived = Get-HighestNumberFromSpecs -SpecsDir $archiveDir",
          "    return [Math]::Max($highestActive, $highestArchived)",
          "}",
          "",
          m[0],
        ].join("\n"),
    },
  ],
};

/** Every rule, in the order `applyOverlayToDir` walks them. */
/**
 * True when the project's constitution declares Principle III, `Test-First for Shared Code`.
 * R5's note points at that principle, so it is only true where the principle exists.
 */
export function constitutionDeclaresSharedCodeTestFirst(projectDir: string): boolean {
  const path = join(projectDir, ".specify", "memory", "constitution.md");
  if (!existsSync(path)) return false;
  return /^### III\. Test-First for Shared Code$/m.test(readFileSync(path, "utf8"));
}

/**
 * R5 — the tasks template (finding C3, decision S3).
 *
 * The first overlay rule that is not a numbering script. `.specify/templates/tasks-template.md`
 * carries an OE-specific note reconciling spec-kit's "tests are OPTIONAL" default with
 * Constitution Principle III, which makes tests mandatory for shared package code. It was
 * a customization site with no rule, no tripwire and no anchor, so `specify init --force`
 * clobbered it silently — the same failure shape as R1-R4, one directory over.
 *
 * The edit is two changes in one sentence, not one: upstream's `OPTIONAL` becomes
 * `OPTIONAL by default` AND the NOTE is appended. Anchoring on the whole sentence keeps
 * them atomic — a half-applied version reading "OPTIONAL" plus the note would contradict
 * itself.
 *
 * `required: true`, unlike every rule above it. R1/R2 are exclusive by `--script` flavor
 * and R3/R4 arrive only with the opt-in git extension, so absence is normal for all four.
 * This template is written by every `specify init` unconditionally; there is no
 * configuration in which it is legitimately missing, so absence is a failure rather than
 * an informational skip.
 *
 * Fixture provenance is checkable rather than asserted: the vanilla fixture's sha256
 * equals the entry `.specify/integrations/speckit.manifest.json` recorded for this path at
 * install time, so it is exactly what `specify init` wrote at the pin — including
 * spec-kit's own `__SPECKIT_COMMAND_TASKS__` -> `/speckit-tasks` substitution, which is an
 * upstream install step and NOT an OE customization. Anchor verified: 1 match.
 */
export const R5_TASKS_TEMPLATE: OverlayRule = {
  file: ".specify/templates/tasks-template.md",
  required: true,
  appliesTo: constitutionDeclaresSharedCodeTestFirst,
  probe: /^\*\*Tests\*\*: .*Constitution Principle III \(unit tests \+ TDD required\)/m,
  edits: [
    {
      anchor:
        /^\*\*Tests\*\*: The examples below include test tasks\. Tests are OPTIONAL - only include them if explicitly requested in the feature specification\.$/m,
      expect: 1,
      apply: () =>
        "**Tests**: The examples below include test tasks. Tests are OPTIONAL by default - " +
        "only include them if explicitly requested in the feature specification. NOTE: " +
        "shared/package code is governed by Constitution Principle III (unit tests + TDD " +
        "required); this OPTIONAL default applies to app-level/feature glue, not to shared " +
        "packages.",
    },
  ],
};

/**
 * R6 — the `/speckit-specify` skill body (finding C6, and the precondition that makes the
 * C1 write-back safe).
 *
 * Step 3's prose tells the agent to scan `specs/` AND `archive/specs/`, matching what the
 * numbering scripts R1-R4 patch. It is the ONLY one of the installed spec-kit skills
 * that OutputEase customizes — established by sweeping every sha256 in
 * `.specify/integrations/claude.manifest.json` against disk (exactly one mismatch), and by
 * probing the 5 `speckit-git-*` skills, which that manifest does not cover, for OE markers
 * (none).
 *
 * **This rule is load-bearing for the write-back, not decorative.** Before finding C1 was
 * fixed, nothing copied `.claude/skills/` back into the neutral source, so the patched body
 * simply survived in `.agents/targets/claude/skills/` and regeneration restored it. The C1
 * fix reverses that: `writeBackSpecKitSkills` now carries whatever `specify init` wrote
 * into the neutral source, so without this rule an upgrade would DELETE the patch instead
 * of merely failing to advance it — an invisible no-op turned into an invisible deletion,
 * shipped as the fix for the first bug. Guarded at the seam by
 * `install.test.ts` -> "overlay + write-back seam".
 *
 * **The target is the GENERATED path, deliberately.** `.claude/skills/...` is what
 * `specify init` writes and what `applyOverlayToDir` already runs over, so the refresh
 * order needs no change: init writes vanilla, this rule patches it, the write-back carries
 * the patched body to the neutral source, and the codex bridge reads the same patched
 * `.claude/` tree. That last link is what actually closes C6 — the codex copy stops being
 * a second hand-maintained prose site and becomes derived. Anchoring at the source path
 * instead would need a second overlay pass and would still leave the bridge reading vanilla.
 *
 * `required: false`: a codex-primary `specify init` writes no `.claude/skills/` at all, so
 * absence is legitimate — the same reasoning R1/R2 use for script-flavor exclusivity.
 * Anchor verified: 1 match; fixture sha256 equals the `claude.manifest.json` entry.
 */
export const R6_SPECIFY_SKILL: OverlayRule = {
  command: "speckit.specify",
  file: ".claude/skills/speckit-specify/SKILL.md",
  required: false,
  probe: /AND `archive\/specs\/` — archived spec numbers are never reused/,
  edits: [
    {
      anchor: /\(next available 3-digit number after scanning existing directories in `specs\/`\)/,
      expect: 1,
      apply: () =>
        "(next available 3-digit number after scanning existing directories in `specs/` " +
        "AND `archive/specs/` — archived spec numbers are never reused; LOCAL PATCH " +
        "matching the numbering scripts, reapply after spec-kit upgrades)",
    },
  ],
};

/**
 * R7 — the spec template's Status field (finding F2, T047).
 *
 * `**Status**: Draft` was a hand-maintained value that nothing derived and nothing checked, and
 * it went stale exactly as Principle VI predicts: unreliable in 4 of the 8 archived specs, which
 * still read `Draft` after shipping. The replacement asserts no state at all. It names `tasks.md`
 * checkbox state as the authority, which `/speckit-archive` gate 1 already reads (as did the
 * retired 007 `notion-sync` runner's `derivedFrom`) — so the consumers agree by construction
 * rather than by anybody remembering to update a seventh place.
 *
 * `required: true`: like R5, this template is written by every `specify init` regardless of script
 * flavor or extension, so absence is a failure rather than a skip.
 *
 * The file was verified PRISTINE before this rule existed — its sha256 matched the
 * `speckit.manifest.json` entry — which is what made it safe to treat the whole `**Status**: Draft`
 * line as vanilla anchor text. The fixture's sha256 matches that same entry.
 *
 * Numbering note: this rule was pre-specified as "R6" while US3 was still unwritten. US3 needed an
 * R6 of its own for `/speckit-specify`, so this one is R7. The roster pin in overlay.test.ts is
 * ordered by array position, not by name, so the names are documentation only.
 */
export const R7_SPEC_TEMPLATE: OverlayRule = {
  file: ".specify/templates/spec-template.md",
  required: true,
  probe: /^\*\*Status\*\*: derived from `tasks\.md` checkbox state/m,
  edits: [
    {
      anchor: /^\*\*Status\*\*: Draft$/m,
      expect: 1,
      apply: () =>
        "**Status**: derived from `tasks.md` checkbox state, not maintained here. A spec with no\n" +
        "`tasks.md` is a draft; one with unchecked boxes is in progress; one with none is complete.",
    },
  ],
};

export const OVERLAY_RULES: readonly OverlayRule[] = [
  R1_CORE_BASH,
  R2_CORE_PWSH,
  R3_EXT_BASH,
  R4_EXT_PWSH,
  R5_TASKS_TEMPLATE,
  R6_SPECIFY_SKILL,
  R7_SPEC_TEMPLATE,
];

/**
 * The rules for a workflow project (spec 016), where spec-kit can be installed for Codex or OpenCode:
 * R6 also for the file that each of those gets, which has the same sentence.
 *
 * They are not in `OVERLAY_RULES`, which app scaffolds are patched by and verified with. One that has
 * spec-kit for Codex would otherwise get another skill than today, and fail `speckit verify` until then.
 */
export const WORKFLOW_OVERLAY_RULES: readonly OverlayRule[] = [
  ...OVERLAY_RULES,
  { ...R6_SPECIFY_SKILL, file: ".agents/skills/speckit-specify/SKILL.md" },
  { ...R6_SPECIFY_SKILL, file: ".opencode/commands/speckit.specify.md" },
];

/**
 * The core numbering scripts. Each is `required: false` because `--script` writes only
 * one of them, but a project with NEITHER has no archive-aware numbering at all, so
 * `numberingCoverageError` turns that pair of skips into a failure.
 */
export const NUMBERING_RULES: readonly OverlayRule[] = [R1_CORE_BASH, R2_CORE_PWSH];

/** `preset`: the text is that of one of the project's presets, and has no place for the change. No failure. */
export type OverlayStatus =
  | "applied"
  | "already"
  | "skipped"
  | "preset"
  | "anchorMissing"
  | "verifyFailed";

/** What to say where a file has the status `preset`. */
export const PRESET_HAS_OWN =
  "A spec-kit preset in this project has its own text for `/speckit-specify`, without the toolkit's change to it. So check that a new spec does not get the number of one in archive/specs/.";

export interface OverlayFileResult {
  file: string;
  status: OverlayStatus;
  /** Human-readable detail. Absent only on `applied` / `already`. */
  detail?: string;
}

export interface OverlayReport {
  results: OverlayFileResult[];
  /** Lines for `PostInstallResult.errors`; empty exactly when `ok`. */
  errors: string[];
  ok: boolean;
}

const FAILED: ReadonlySet<OverlayStatus> = new Set<OverlayStatus>([
  "anchorMissing",
  "verifyFailed",
]);

function report(results: OverlayFileResult[]): OverlayReport {
  const errors = results
    .filter((result) => FAILED.has(result.status))
    .map(
      (result) =>
        `archive-aware numbering NOT applied: ${result.detail ?? result.status} ` +
        "Feature numbering will reuse archived numbers once archive/specs/ exists. " +
        "Re-run: outputease speckit verify",
    );
  const coverage = numberingCoverageError(results);
  if (coverage !== null) errors.push(coverage);
  return { results, errors, ok: errors.length === 0 };
}

/**
 * The error for a project where every numbering script was skipped as absent, or `null`.
 *
 * Fires only when BOTH `NUMBERING_RULES` files appear in `results` as `skipped`, so a
 * walk over a subset of the rules (or none, as verify on a project without `.specify/`)
 * never reports it.
 */
export function numberingCoverageError(
  results: readonly { file: string; status: OverlayStatus }[],
): string | null {
  const allSkipped = NUMBERING_RULES.every((rule) =>
    results.some((result) => result.file === rule.file && result.status === "skipped"),
  );
  if (!allSkipped) return null;
  return (
    `archive-aware numbering NOT applied: neither ${R1_CORE_BASH.file} nor ${R2_CORE_PWSH.file} ` +
    `exists (expected spec-kit ${SPECKIT_REF}). Feature numbering will reuse archived numbers ` +
    "once archive/specs/ exists. Re-run: outputease speckit verify"
  );
}

/** Detail for a rule whose `appliesTo` gate is closed. */
const NOT_APPLICABLE_DETAIL =
  "not applicable: the constitution has no Principle III 'Test-First for Shared Code'";

/** Absent-file outcome. This is the ONLY place `rule.required` is consulted. */
function absentResult(rule: OverlayRule): OverlayFileResult {
  return rule.required
    ? {
        file: rule.file,
        status: "anchorMissing",
        detail: `file not found: ${rule.file} (expected spec-kit ${SPECKIT_REF}).`,
      }
    : { file: rule.file, status: "skipped", detail: "not installed" };
}

/** The result where the text around a change is not there, or is there more often than it should be. */
function unanchored(
  projectDir: string,
  { file, command }: OverlayRule,
  err: OverlayAnchorError,
): OverlayFileResult {
  if (command !== undefined && hasPresetFor(projectDir, command)) {
    return { file, status: "preset", detail: PRESET_HAS_OWN };
  }
  const detail = `${err.message} (expected spec-kit ${SPECKIT_REF}).`;
  return { file, status: "anchorMissing", detail };
}

/**
 * Apply every rule to a project directory, in place.
 *
 * A file that is PRESENT but unpatchable is always a hard failure, whatever
 * `rule.required` says — `required` covers absence only. A present-but-
 * unpatchable git extension silently yielding vanilla numbering is the sharpest
 * correctness edge in this design and must not be reachable. The one exception is a command
 * that a preset of the project's has a text of its own for: specify puts that text back in
 * every run, and it is the user's choice.
 *
 * Never throws for an overlay-shaped failure; it reports. `init` degrades
 * rather than aborts, matching the existing post-install posture.
 */
export function applyOverlayToDir(
  projectDir: string,
  rules: readonly OverlayRule[] = OVERLAY_RULES,
): OverlayReport {
  const results: OverlayFileResult[] = [];

  for (const rule of rules) {
    if (rule.appliesTo && !rule.appliesTo(projectDir)) {
      results.push({ file: rule.file, status: "skipped", detail: NOT_APPLICABLE_DETAIL });
      continue;
    }

    const abs = join(projectDir, ...rule.file.split("/"));

    if (!existsSync(abs)) {
      results.push(absentResult(rule));
      continue;
    }

    const source = readFileSync(abs, "utf8");
    if (countMatches(source, rule.probe) > 0) {
      results.push({ file: rule.file, status: "already" });
      continue;
    }

    let patched: string;
    try {
      patched = applyOverlay(source, rule);
    } catch (err) {
      if (err instanceof OverlayAnchorError) {
        results.push(unanchored(projectDir, rule, err));
        continue;
      }
      if (err instanceof OverlayVerifyError) {
        results.push({ file: rule.file, status: "verifyFailed", detail: `${err.message}.` });
        continue;
      }
      throw err;
    }

    // A cloned repository can bring a link here, and the file that it leads to is not ours to patch.
    if (!isInProject(realpathSync(abs), realpathSync(projectDir))) {
      const detail = `${rule.file} leads out of the project, so it was not patched.`;
      results.push({ file: rule.file, status: "anchorMissing", detail });
      continue;
    }

    // Truncating write; the scripts' executable bit is preserved.
    writeFileSync(abs, patched, "utf8");

    if (countMatches(readFileSync(abs, "utf8"), rule.probe) === 0) {
      results.push({
        file: rule.file,
        status: "verifyFailed",
        detail: `probe did not match after writing ${rule.file}.`,
      });
      continue;
    }

    results.push({ file: rule.file, status: "applied" });
  }

  return report(results);
}

/**
 * Probe-only inspection for `outputease speckit verify`. Writes nothing.
 *
 * A present file whose anchors are intact but whose patch is absent reports
 * `verifyFailed` — the file is not in the verified state, and calling it
 * `anchorMissing` would be untrue.
 */
export function verifyOverlay(
  projectDir: string,
  rules: readonly OverlayRule[] = OVERLAY_RULES,
): OverlayReport {
  const results: OverlayFileResult[] = [];

  for (const rule of rules) {
    if (rule.appliesTo && !rule.appliesTo(projectDir)) {
      results.push({ file: rule.file, status: "skipped", detail: NOT_APPLICABLE_DETAIL });
      continue;
    }

    const abs = join(projectDir, ...rule.file.split("/"));

    if (!existsSync(abs)) {
      results.push(absentResult(rule));
      continue;
    }

    const source = readFileSync(abs, "utf8");
    if (countMatches(source, rule.probe) > 0) {
      results.push({ file: rule.file, status: "already" });
      continue;
    }

    const broken = rule.edits.findIndex(
      (edit) => countMatches(source, edit.anchor) !== edit.expect,
    );
    if (broken === -1) {
      results.push({
        file: rule.file,
        status: "verifyFailed",
        detail: `overlay not applied to ${rule.file}; anchors are intact.`,
      });
      continue;
    }

    const anchorError = new OverlayAnchorError(
      rule.file,
      broken,
      rule.edits[broken]?.expect ?? 0,
      countMatches(source, rule.edits[broken]?.anchor ?? /$^/),
    );
    results.push(unanchored(projectDir, rule, anchorError));
  }

  return report(results);
}
