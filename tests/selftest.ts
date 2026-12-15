#!/usr/bin/env bun
/**
 * End-to-end test of the factory: generate a project, run every gate and the browser tests, add a
 * slice, run every gate again, then smoke-test the real worker and run two `axioms dev` servers
 * side by side. If this passes, `axioms new` hands out a project that is green from its first
 * commit, and `axioms slice` keeps it green.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { PKG_ROOT } from "../cli/shell"
import { collectOutput, pollStatus, survivors, watchTree } from "./processes"

// The generated project pins this unreleased checkout with an absolute file: path on purpose.
process.env.AXIOMS_ALLOW_LOCAL_HARNESS = "1"

const workdir = mkdtempSync(join(tmpdir(), "axioms-selftest-"))
const app = join(workdir, "selftest-app")
const cli = join(PKG_ROOT, "cli", "main.ts")

const step = async (input: {
  readonly name: string
  readonly cmd: string[]
  readonly cwd: string
  /** The step passes when the command fails, e.g. a hook rejecting a bad commit. */
  readonly expectFailure?: boolean
  /** Text the command's combined output must contain. */
  readonly expectOutput?: ReadonlyArray<string>
}) => {
  console.error(`\n━━ selftest: ${input.name} ━━`)
  const capture = input.expectOutput !== undefined
  const proc = Bun.spawn(input.cmd, {
    cwd: input.cwd,
    env: { ...process.env },
    stdout: capture ? "pipe" : "inherit",
    stderr: capture ? "pipe" : "inherit",
  })
  const output = capture
    ? (
        await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()])
      ).join("")
    : ""
  process.stderr.write(output)
  const code = await proc.exited
  const missing = (input.expectOutput ?? []).filter((text) => !output.includes(text))
  if ((code !== 0) !== (input.expectFailure ?? false) || missing.length > 0) {
    for (const text of missing) console.error(`✖ output does not mention: ${text}`)
    console.error(`✖ selftest failed at: ${input.name} (project kept at ${app})`)
    process.exit(1)
  }
}

await step({
  name: "new",
  cmd: ["bun", cli, "new", app, "--harness", `file:${PKG_ROOT}`],
  cwd: workdir,
})
await step({
  name: "commit-msg hook rejects a free-form message",
  cmd: ["git", "commit", "--allow-empty", "-m", "wip stuff"],
  cwd: app,
  expectFailure: true,
})
await step({ name: "sync", cmd: ["bun", cli, "sync"], cwd: app })
await step({
  name: "sync on a fresh project changes nothing",
  cmd: ["git", "diff", "--exit-code"],
  cwd: app,
})
await step({ name: "check (fresh)", cmd: ["bun", cli, "check"], cwd: app })

// deploy.yml is a gate: doctor fails without it and sync puts the template's back. The project
// has no GitHub remote, so the deploy secrets are reported as not verified, never as a failure.
await step({
  name: "doctor --json passes and says the deploy secrets were not verified",
  cmd: ["bun", cli, "doctor", "--json"],
  cwd: app,
  expectOutput: ['"pass": true', "CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID not verified"],
})
rmSync(join(app, ".github", "workflows", "deploy.yml"))
await step({
  name: "doctor fails without deploy.yml",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: [".github/workflows/deploy.yml is missing"],
})
await step({ name: "sync adds deploy.yml back", cmd: ["bun", cli, "sync"], cwd: app })
await step({
  name: "sync restored the template's deploy.yml",
  cmd: ["git", "diff", "--exit-code"],
  cwd: app,
})
// The other mode: deploy.yml runs only when started by hand, and doctor and the linters accept it.
const manualApp = join(workdir, "manual-app")
await step({
  name: "new --deploy manual",
  cmd: [
    "bun",
    cli,
    "new",
    manualApp,
    "--deploy",
    "manual",
    "--no-install",
    "--harness",
    `file:${PKG_ROOT}`,
  ],
  cwd: workdir,
})
await step({
  name: "doctor accepts a manual-only deploy",
  cmd: ["bun", cli, "doctor"],
  cwd: manualApp,
})
await step({
  name: "lint-workflows on the manual deploy.yml",
  cmd: ["bun", cli, "lint-workflows"],
  cwd: manualApp,
})
/** Like `step`, and every process the command started (wrangler, workerd) must be gone after it. */
const watchedStep = async (input: {
  readonly name: string
  readonly cmd: string[]
  readonly cwd: string
  readonly expectFailure?: boolean
}) => {
  console.error(`\n━━ selftest: ${input.name} ━━`)
  const proc = Bun.spawn(input.cmd, { cwd: input.cwd, stdout: "inherit", stderr: "inherit" })
  const tree = watchTree(proc.pid)
  const code = await proc.exited
  const left = await survivors(await tree.stop())
  const problems = [
    (code !== 0) !== (input.expectFailure ?? false) ? `exit code ${code}` : null,
    left === "" ? null : `processes still running:\n${left}`,
  ].filter((problem) => problem !== null)
  if (problems.length > 0) {
    console.error(
      `✖ selftest failed at: ${input.name} (${problems.join("; ")}) (project kept at ${app})`,
    )
    process.exit(1)
  }
}

// The browser tests (issue #13): the template's health page test passes on a fresh project, a
// failing test fails the run, and neither run leaves wrangler or workerd behind.
await watchedStep({ name: "e2e (fresh)", cmd: ["bun", cli, "e2e"], cwd: app })
const brokenE2e = join(app, "apps", "web", "e2e", "broken.e2e.ts")
await Bun.write(
  brokenE2e,
  'import { expect, it } from "bun:test"\n\nit("fails on purpose", () => {\n  expect(1).toBe(2)\n})\n',
)
await watchedStep({
  name: "e2e fails on a failing test and still stops the server",
  cmd: ["bun", cli, "e2e"],
  cwd: app,
  expectFailure: true,
})
rmSync(brokenE2e)

// Dropping the e2e gate from CI, or skipping it in the pre-push hook, is drift doctor names.
const ciFile = join(app, ".github", "workflows", "ci.yml")
const ciText = await Bun.file(ciFile).text()
await Bun.write(ciFile, ciText.replace("      - run: bunx axioms e2e\n", ""))
await step({
  name: "doctor fails when CI drops the e2e job",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: ["ci.yml never runs `axioms e2e`"],
})
await Bun.write(ciFile, ciText)
const hooksFile = join(app, "lefthook.yml")
const hooksText = await Bun.file(hooksFile).text()
await Bun.write(hooksFile, `${hooksText}pre-push:\n  jobs:\n    - name: e2e\n      skip: true\n`)
await step({
  name: "doctor fails when lefthook.yml skips the pre-push e2e job",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: ["lefthook.yml redefines the pre-push `e2e` job"],
})
await Bun.write(hooksFile, hooksText)

// Bypasses that took one line: the lite marker on an app, a file in a folder every gate skips,
// and a gate step with an `exit 0` before the gate. Each must fail the doctor by name.
const pkgFile = join(app, "package.json")
const pkgText = await Bun.file(pkgFile).text()
const pkgJson: unknown = JSON.parse(pkgText)
await Bun.write(
  pkgFile,
  JSON.stringify({ ...(pkgJson as object), axioms: { profile: "lite" } }, null, 2),
)
await step({
  name: "doctor fails on the lite marker in an app project",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: ['sets "axioms": { "profile": "lite" }, but this is an app project'],
})
await Bun.write(pkgFile, pkgText)
const hidden = join("apps", "server", "src", "dist", "hidden.ts")
mkdirSync(join(app, "apps", "server", "src", "dist"), { recursive: true })
await Bun.write(join(app, hidden), "// @ts-ignore\nexport const x: number = 'a'\n")
Bun.spawnSync(["git", "add", "-f", hidden], { cwd: app })
await step({
  name: "doctor fails on a committed file in a dist/ folder",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: [
    `sit in a folder every gate skips (dist/, node_modules/ or .wrangler/): ${hidden}`,
  ],
})
Bun.spawnSync(["git", "rm", "-q", "--cached", "-f", hidden], { cwd: app })
rmSync(join(app, "apps", "server", "src", "dist"), { recursive: true })
await Bun.write(
  ciFile,
  ciText.replace(
    "      - run: bunx axioms check\n",
    "      - run: |\n          exit 0\n          bunx axioms check\n",
  ),
)
await step({
  name: "doctor fails when a CI gate step exits before the gate",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: ["ci.yml never runs `axioms check`"],
})
await Bun.write(ciFile, ciText)

// A formatting-only change: check names the file and the fix command, never Biome's diff (issue
// #10). The lint section must stay a few lines; Biome's diff of this one file is 62 lines (29 KB
// with color). The whole run, every gate included, has a looser budget.
const MAX_LINT_LINES = 10
const MAX_CHECK_LINES = 200
const reflowed = join("apps", "server", "src", "features", "health", "health.core.ts")
const reflowedPath = join(app, reflowed)
const formatted = await Bun.file(reflowedPath).text()
await Bun.write(reflowedPath, formatted.replaceAll("\n  ", "\n      "))
console.error("\n━━ selftest: check names a formatting-only change and the fix command ━━")
const formatRun = Bun.spawn(["bun", cli, "check"], { cwd: app, stdout: "pipe", stderr: "pipe" })
const [formatOut, formatErr] = await Promise.all([
  new Response(formatRun.stdout).text(),
  new Response(formatRun.stderr).text(),
])
const formatOutput = formatOut + formatErr
console.error(formatOutput)
const checkLines = formatOutput.split("\n").length
const lintLines = (formatOutput.split("── lint ──")[1] ?? "")
  .split("\n── ")[0]
  ?.trim()
  .split("\n").length
const formatProblems = [
  (await formatRun.exited) === 0 ? "check passed" : null,
  formatOutput.includes(reflowed) ? null : `the output does not name ${reflowed}`,
  formatOutput.includes("run `bun run lint` to fix") ? null : "the output has no fix command",
  lintLines !== undefined && lintLines <= MAX_LINT_LINES
    ? null
    : `the lint section has ${lintLines} lines, over ${MAX_LINT_LINES}`,
  checkLines < MAX_CHECK_LINES ? null : `${checkLines} lines, over ${MAX_CHECK_LINES}`,
].filter((problem) => problem !== null)
if (formatProblems.length > 0) {
  console.error(`✖ selftest failed at: formatting-only check (${formatProblems.join("; ")})`)
  process.exit(1)
}
await Bun.write(reflowedPath, formatted)

// A promotion that only flips the status word: the notes gate must reject it, then accept the fix.
const notePath = join(app, ".agents", "notes", "implemented", "process", "2026-01-01-use-d1.md")
const note = (body: string) =>
  `# Agent Note: Use D1\n\nStatus: implemented\n\n## Problem\n\nThe app needs storage.\n\n${body}`
await Bun.write(notePath, note("## Proposal\n\nUse D1.\n\n## Alternatives considered\n\nNone.\n"))
await step({
  name: "notes rejects a proposal promoted by its status word only",
  cmd: ["bun", cli, "notes"],
  cwd: app,
  expectFailure: true,
})
await Bun.write(
  notePath,
  note(
    "## Decision\n\nThe app stores data in D1.\n\n## Alternatives considered\n\nNone.\n\n## Consequences\n\nOne vendor.\n",
  ),
)
await step({ name: "notes accepts the rewritten note", cmd: ["bun", cli, "notes"], cwd: app })
rmSync(join(app, ".agents", "notes", "implemented"), { recursive: true })
// A slice that owns no data gets no io file and leaves runtime.ts alone.
await step({ name: "slice --no-io", cmd: ["bun", cli, "slice", "search", "--no-io"], cwd: app })
await step({
  name: "slice --no-io leaves runtime.ts unchanged",
  cmd: ["git", "diff", "--exit-code", "--", "apps/server/src/platform/runtime.ts"],
  cwd: app,
})
// Replace the stub core with a real one that fails with its own tag. The stub's InvalidSearchId
// is now orphaned in http.ts: doctor must name it and the slice that left it.
const searchDir = join(app, "apps", "server", "src", "features", "search")
for (const file of readdirSync(searchDir)) {
  const path = join(searchDir, file)
  await Bun.write(
    path,
    (await Bun.file(path).text()).replaceAll("InvalidSearchId", "InvalidSearchQuery"),
  )
}
await step({
  name: "doctor names the stub tag a replaced core left behind",
  cmd: ["bun", cli, "doctor"],
  cwd: app,
  expectFailure: true,
  expectOutput: ["InvalidSearchId", "`axioms slice search`"],
})
const httpPath = join(app, "apps", "server", "src", "platform", "http.ts")
await Bun.write(
  httpPath,
  (await Bun.file(httpPath).text()).replace("InvalidSearchId: 400", "InvalidSearchQuery: 400"),
)
await step({ name: "slice", cmd: ["bun", cli, "slice", "widgets"], cwd: app })
// Point the stub io at a real table: the generated route test (id "abc" answers 200) now passes
// only if testApp() applied the migration, and the smoke test only if wrangler's D1 did.
await Bun.write(
  join(app, "apps", "server", "migrations", "0001_widgets.sql"),
  "CREATE TABLE widgets (id TEXT PRIMARY KEY);\nINSERT INTO widgets (id) VALUES ('abc');\n",
)
const widgetsIo = join(app, "apps", "server", "src", "features", "widgets", "widgets.io.ts")
const stubIo = await Bun.file(widgetsIo).text()
if (!stubIo.includes('FIND_BY_ID = "SELECT ? AS id"')) {
  console.error(`✖ selftest: widgets.io.ts has no stub query to replace (project kept at ${app})`)
  process.exit(1)
}
await Bun.write(widgetsIo, stubIo.replace("SELECT ? AS id", "SELECT id FROM widgets WHERE id = ?"))

// A door is added with its first consumer (issue #9). search owns no data: no service to publish.
await step({
  name: "slice --door refuses a slice without an io file",
  cmd: ["bun", cli, "slice", "search", "--door"],
  cwd: app,
  expectFailure: true,
  expectOutput: ["search has no search.io.ts"],
})
await step({
  name: "slice --door adds only the door to an existing slice",
  cmd: ["bun", cli, "slice", "widgets", "--door"],
  cwd: app,
  expectOutput: [
    "created apps/server/src/features/widgets/widgets.door.ts",
    'import { WidgetsIo } from "../widgets/widgets.door"',
  ],
})
// Before the consumer imports it, the dead code gate fails and says what the canon says to do.
await step({
  name: "check fails on a door export nothing imports, naming the fix",
  cmd: ["bun", cli, "check"],
  cwd: app,
  expectFailure: true,
  expectOutput: [
    "widgets.door.ts",
    "a door exports only what another slice already imports",
    'import from "../widgets/widgets.door" in the slice that uses it',
    "✖ check failed: dead code",
  ],
})
// The consumer: search reads through the widgets door.
const searchRoutes = join(searchDir, "search.routes.ts")
const searchSource = await Bun.file(searchRoutes).text()
const consumerEdits: ReadonlyArray<readonly [string, string]> = [
  [
    'import { buildSearch, parseSearchId } from "./search.core"',
    'import { WidgetsIo } from "../widgets/widgets.door"\nimport { buildSearch, parseSearchId } from "./search.core"',
  ],
  ["RouteRuntime<never>", "RouteRuntime<WidgetsIo>"],
  [
    "return buildSearch({ id })",
    "const widget = yield* (yield* WidgetsIo).findById(id)\nreturn buildSearch({ id: widget.id })",
  ],
]
const missingAnchor = consumerEdits.find(([from]) => !searchSource.includes(from))
if (missingAnchor !== undefined) {
  console.error(
    `✖ selftest: search.routes.ts has no \`${missingAnchor[0]}\` (project kept at ${app})`,
  )
  process.exit(1)
}
let consumer = searchSource
for (const [from, to] of consumerEdits) consumer = consumer.replace(from, to)
await Bun.write(searchRoutes, consumer)
await step({
  name: "format the consumer",
  cmd: ["bun", cli, "biome", "check", "--write", searchRoutes],
  cwd: app,
})
await step({ name: "check (with slice and door consumer)", cmd: ["bun", cli, "check"], cwd: app })
/**
 * `axioms smoke --json`, with the behavior pass checked as its own gate in the report: it passes,
 * or it fails and its evidence names `failingRoute`.
 */
const smokeBehavior = async (input: { readonly name: string; readonly failingRoute?: string }) => {
  console.error(`\n━━ selftest: ${input.name} ━━`)
  const proc = Bun.spawn(["bun", cli, "smoke", "--json"], {
    cwd: app,
    stdout: "pipe",
    stderr: "inherit",
  })
  const stdout = await new Response(proc.stdout).text()
  const code = await proc.exited
  const report = JSON.parse(stdout) as {
    readonly gates: ReadonlyArray<{ name: string; pass: boolean; errors?: string[] }>
  }
  const gate = report.gates.find(({ name }) => name === "behavior")
  const expectPass = input.failingRoute === undefined
  const named = (gate?.errors ?? []).some((line) => line.includes(input.failingRoute ?? ""))
  const problems = [
    (code === 0) === expectPass ? null : `smoke exited ${code}`,
    gate === undefined ? "the --json report has no behavior gate" : null,
    gate !== undefined && gate.pass !== expectPass
      ? `the behavior gate pass is ${gate.pass}`
      : null,
    expectPass || named ? null : `the behavior gate does not name ${input.failingRoute}`,
  ].filter((problem) => problem !== null)
  if (problems.length > 0) {
    console.error(stdout)
    console.error(
      `✖ selftest failed at: ${input.name} (${problems.join("; ")}; project kept at ${app})`,
    )
    process.exit(1)
  }
}

// Plant routes in front of the slices: each string is inserted before the health mount.
const apiPath = join(app, "apps", "server", "src", "api.ts")
const api = await Bun.file(apiPath).text()
const plant = (routes: ReadonlyArray<string>) =>
  Bun.write(
    apiPath,
    api.replace('.route("/health",', `${routes.join("\n    ")}\n    .route("/health",`),
  )
// A write route that takes no body never parses it, so it answers malformed JSON with a 2xx.
const ping = '.post("/ping", (c) => c.json({ ok: true }))'
// A route that parses the body itself throws on malformed JSON: a 500 the pass must name.
const throwing = '.post("/planted", async (c) => c.json(await c.req.json()))'

// The generated slice's POST /:id and a body-less route pass the behavior pass as written.
await plant([ping])
await smokeBehavior({ name: "smoke --json (the behavior pass is its own gate)" })
await plant([ping, throwing])
await smokeBehavior({
  name: "smoke fails on a route that throws on a malformed body",
  failingRoute: "POST /api/planted",
})
await Bun.write(apiPath, api)

// Two `axioms dev --port 0` runs side by side in one project (issue #14): each picks its own
// ports, applies the migrations to its own state (so /api/widgets finds the migrated row), and
// answers on its own URL. Both are then stopped, and every process they started must be gone.
console.error("\n━━ selftest: two axioms dev runs at once, each on its own port and state ━━")
const devRuns = ["a", "b"].map((name) => {
  const persistTo = join(workdir, `dev-state-${name}`)
  const proc = Bun.spawn(["bun", cli, "dev", "--port", "0", "--persist-to", persistTo], {
    cwd: app,
    stdout: "pipe",
    stderr: "pipe",
  })
  return { name, proc, tree: watchTree(proc.pid), output: collectOutput(proc) }
})
const devUrls = await Promise.all(
  devRuns.map(async (run) => (await run.output.waitFor(/app on (http:\/\/127\.0\.0\.1:\d+)/))?.[1]),
)
const devProblems: string[] = []
for (const [index, run] of devRuns.entries()) {
  const url = devUrls[index]
  if (url === undefined) {
    devProblems.push(`dev ${run.name} never printed its URL`)
    continue
  }
  for (const path of ["/api/health", "/api/widgets?id=abc"]) {
    const status = await pollStatus(`${url}${path}`)
    if (status !== 200) devProblems.push(`dev ${run.name}: ${url}${path} answered ${status}`)
  }
}
if (devUrls[0] !== undefined && devUrls[0] === devUrls[1]) {
  devProblems.push(`both runs share ${devUrls[0]}`)
}
for (const run of devRuns) run.proc.kill("SIGTERM")
for (const run of devRuns) {
  await run.proc.exited
  await run.output.done
  const left = await survivors(await run.tree.stop())
  if (left !== "") devProblems.push(`dev ${run.name} left processes running:\n${left}`)
}
if (devProblems.length > 0) {
  for (const run of devRuns) process.stderr.write(run.output.text())
  console.error(`✖ selftest failed at: parallel dev (${devProblems.join("; ")})`)
  process.exit(1)
}
console.error(`✓ two dev runs answered on ${devUrls.join(" and ")} and stopped cleanly`)
await step({ name: "deploy dry run", cmd: ["bun", cli, "deploy", "--dry-run"], cwd: app })
await step({
  name: "deploy refuses placeholders",
  cmd: ["bun", cli, "deploy"],
  cwd: app,
  expectFailure: true,
})
await step({ name: "stage the slice", cmd: ["git", "add", "-A"], cwd: app })
await step({ name: "commit the slice", cmd: ["git", "commit", "-qm", "feat: widgets"], cwd: app })

// A staged secret must never reach a commit. The fake token is assembled at runtime so the
// factory's own history never contains a string its own secret scan would flag.
const secretsPath = join(app, "secrets.txt")
const fakeToken = ["ghp", "Zk9pQ4rT8wY3nB6vC1mD5sF0hJ2aL4eX7Gq2"].join("_")
await Bun.write(secretsPath, `github_token = "${fakeToken}"\n`)
await step({ name: "stage a fake secret", cmd: ["git", "add", "secrets.txt"], cwd: app })
await step({
  name: "secret-scan flags the staged secret",
  cmd: ["bun", cli, "secret-scan", "--staged"],
  cwd: app,
  expectFailure: true,
})
await step({
  name: "pre-commit hook blocks the staged secret",
  cmd: ["git", "commit", "-qm", "feat: add config"],
  cwd: app,
  expectFailure: true,
})
await step({ name: "unstage the fake secret", cmd: ["git", "reset", "-q"], cwd: app })
rmSync(secretsPath)

await step({
  name: "ci dry run (every CI job on a clean clone)",
  cmd: ["bun", cli, "ci-dry-run", "--all"],
  cwd: app,
})

// Break CI on purpose: the dry run must catch it before a push would.
const ciPath = join(app, ".github", "workflows", "ci.yml")
await Bun.write(
  ciPath,
  (await Bun.file(ciPath).text()).replace(
    "      - run: bunx axioms check",
    "      - run: bunx axioms check\n      - run: bun run no-such-script",
  ),
)
await step({
  name: "commit a broken workflow",
  cmd: ["git", "commit", "-qam", "ci: break it"],
  cwd: app,
})
await step({
  name: "ci dry run catches the broken workflow",
  cmd: ["bun", cli, "ci-dry-run", "--all"],
  cwd: app,
  expectFailure: true,
})

rmSync(workdir, { recursive: true, force: true })
console.error(
  "\n✓ selftest: new, check, e2e, slice, check, smoke, dev, secret scan, deploy dry run and CI dry run all behaved",
)
