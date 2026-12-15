# Agent Note: Gates a name or a line can switch off

Status: implemented

## Problem

The harness promises that an agent cannot lower its walls. A review of v0.16.0 found six ways to
switch a gate off with a one-line change that looks harmless in a diff:

- `"axioms": { "profile": "lite" }` in an app project's package.json made the doctor skip the
  smoke, deploy, tsconfig, Effect and allowlist checks, shrank the required CI gates to three, and
  turned `axioms e2e` (and with it the pre-push e2e job) into a no-op.
- Biome and the suppression and co-location scans skip `dist/`, `node_modules/` and `.wrangler/`
  at any depth, so `apps/server/src/dist/x.ts` was code no gate read, while `tsc` still compiled
  it and the worker still shipped it.
- The suppression scan only saw a directive after `//`, after `/*` or after a leading `*`. A
  `@ts-ignore` on a bare line inside a block comment passed. Any file named `*.gen.ts` was exempt.
- Tests and `*.bun.ts` adapters get relaxed bans by file name, and nothing stopped shipped code
  from importing one.
- The doctor accepted a CI step when any line of its `run:` was the gate, so `exit 0` above it
  passed, and it ignored `shell:` and `working-directory:`, so `shell: "true {0}"` passed.
- gitleaks loads a repo's `.gitleaks.toml`, which can allowlist every path, and honours inline
  `gitleaks:allow` comments. The CI job checked out one commit, so a secret added and removed
  inside a PR was never scanned.

## Decision

- **Profile.** `effectiveProfile` in `cli/doctor.core.ts` returns `app` whenever every file in
  `APP_SHAPE_FILES` (`apps/server/src/api.ts`, `apps/server/wrangler.jsonc`) exists, whatever
  package.json says. On such a project the lite marker is a `profile` finding, and every app check
  still runs. `axioms e2e` and `axioms sync` use the same rule through `projectProfile` in
  `cli/commands/doctor.ts`. The layout can only make the doctor stricter: a project without the
  marker is an app, as before.
- **Skipped folders.** The doctor reads `git ls-files --cached --others --exclude-standard` and
  reports a `files` finding for any path with a `dist/`, `node_modules/` or `.wrangler/` segment.
  The skip patterns stay as they are; build output just never enters the repository.
- **Suppressions.** `cli/suppressions.core.ts` tracks block comments across lines and checks all
  comment text. Only tests, `routeTree.gen.ts` and `worker-configuration.d.ts` are exempt.
- **Relaxed modules.** A Biome `noRestrictedImports` pattern (`RELAXED_MODULES` in
  `harness/biome.rules.ts`) rejects `*.test`, `*.spec` and `*.bun` imports in the base config, in
  feature files and in cores. Tests, adapters and tooling keep their own import options, which
  replace it.
- **CI gate steps.** A gate counts only when its `run:` is the command alone, and neither the
  step, its job's `defaults.run` nor the workflow's sets `shell` or `working-directory`. The same
  rule covers deploy.yml.
- **Secret scan.** `axioms secret-scan` passes `--config harness/gitleaks.toml` (gitleaks's
  default rules, unchanged) and `--ignore-gitleaks-allow`. The `secret-scan` job in the template,
  in the workflow `axioms adopt` stamps and in the factory checks out with `fetch-depth: 0`, and
  the doctor fails a secret-scan job that does not.

This reverses the accepted risk in [the adopt note](../feature/2026-10-15-axioms-adopt.md) that a
project could hand-write the lite key, and the inline `gitleaks:allow` escape in
[the secret-scan note](2026-10-15-secret-scan-gate.md). Both notes link back here.

## Alternatives considered

**Detect the profile from the layout alone.** The adopt note turned this down because deleting a
folder would reclassify an app as lite. Using the layout only to override the marker keeps that
protection: removing a file never removes a check.

**Anchor the skip patterns to known build folders** (`apps/web/dist`). Adopted repos put build
output in different places, so a fixed list would either miss some or flag real build folders.
Refusing files in those folders anywhere works for both profiles.

**Reject a repo `.gitleaks.toml` in the doctor.** It explains the problem but leaves the scan
weakened until someone fixes it. Passing `--config` makes the file inert, so the scan cannot be
weakened at all.

**Allow multi-line gate steps and parse them as shell.** Shell has too many ways to skip a line
(`exit`, `if`, `trap`, functions) to check reliably. One command per step is simple to read and
to enforce.

## Consequences

- A project that relied on any of these passes fails `check` after upgrading, with a remedy for
  each finding. That is the intent.
- An adopted repo that commits build output, such as a GitHub Action with a committed `dist/`,
  fails the `files` check. It has to build in CI instead.
- A gate step that ran setup and the gate in one `run:` must be split into two steps.
- Generated code other than the TanStack route tree and wrangler's env types is checked for
  suppressions. A tool that writes another generated file needs its name added to `EXEMPT`.
- Not covered here: Grit patterns that only match one spelling (`const {Date: D} = globalThis`),
  local hook overrides beyond the e2e job, and gate steps that rely on `env:`. Those are the next
  hardening pass.

## Verification

- `bun run verify`: 393 tests. `cli/doctor.core.test.ts` covers the lite marker on an app project,
  files in skipped folders, gate steps with an extra line, a `shell:`, a `working-directory:` or
  `defaults.run`, and a shallow secret-scan checkout. `cli/suppressions.core.test.ts` covers block
  comments and a fake `*.gen.ts`. `tests/rules.test.ts` has three should-catch and three
  should-not-catch fixtures for the relaxed-module imports.
- By hand: a repo with `.gitleaks.toml` allowlisting `.*` and a `ghp_` token marked
  `gitleaks:allow` scans clean with plain `gitleaks git` and reports one leak with the harness
  config and `--ignore-gitleaks-allow`.
