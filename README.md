# factory

A harness, a CLI (`axioms`) and an app template for TypeScript apps that coding agents build. The
harness is a set of lint rules, git hooks, CI jobs and agent instructions. Projects install it as
a pinned dependency, so a rule fixed here reaches every project with a version bump.

## Why it exists

An agent can only build unattended if we trust its output, and we only trust what we control.
The factory controls the model with deterministic checks: a program, not a prompt, passes or fails
every change, with the same verdict on every run.

```mermaid
flowchart TB
    subgraph problem["1. The problem: we can't trust raw model output"]
        direction LR
        p1["<b>The model is probabilistic</b><br/>the same prompt can give two answers"]
        p2["<b>A rule in a prompt is a request</b><br/>followed most of the time, not every time"]
        p3["<b>So every line needs a reviewer</b><br/>throughput stops at human reading speed"]
        p1 ~~~ p2 ~~~ p3
    end

    subgraph idea["2. The idea: trust is earned through control"]
        c1["Deterministic checks"] -->|give| c2["Control"] -->|earns| c3["Trust"] -->|allows| c4["Automation"]
    end

    subgraph walls["3. Advice versus walls"]
        direction LR
        a1["<b>Advice</b>: a prompt or AGENTS.md<br/>the model can ignore it, and it fails silently"]
        a2["<b>Wall</b>: a hook, lint rule or required check<br/>the model can't argue with an exit code"]
        rule["<b>The factory rule</b><br/>every rule is a tool. No tool, no rule."]
        a1 ~~~ a2 ~~~ rule
    end

    subgraph checkpoints["4. Five checkpoints between the model and main"]
        s0(["The agent writes code"]) --> s1["<b>1. Session</b><br/>canon as AGENTS.md, skills,<br/>gate-only allowlist"]
        s1 -->|commit| s2["<b>2. pre-commit</b><br/>gitleaks, Biome + Grit,<br/>notes gate, commit-msg"]
        s2 -->|push| s3["<b>3. pre-push</b><br/>axioms check,<br/>CI dry run, e2e"]
        s3 -->|open PR| s4["<b>4. CI</b><br/>check, smoke, e2e, deploy dry run,<br/>workflow lint, secret scan, pr-body"]
        s4 -->|all green| s5["<b>5. Ruleset</b><br/>PRs only, seven required checks,<br/>a review, no force push"]
        s5 -->|merge| s6(["main"])
        s2 & s3 & s4 -.->|red| fail["<b>Any red check</b><br/>the step stops, the agent reads<br/>the error and tries again"]
        fail -.->|back to the agent| s0
    end

    subgraph lint["5. What the lint walls enforce in the code"]
        direction LR
        w1["<b>Pure core</b><br/>no throw, await, Date or I/O in *.core.ts"]
        w2["<b>Every core has a test</b><br/>no *.core.ts without *.core.test.ts"]
        w3["<b>Decode at the edge</b><br/>no .json() as T"]
        w4["<b>Small blast radius</b><br/>slices meet only through door.ts"]
        w5["<b>Typed wire</b><br/>no raw fetch, only hc&lt;AppType&gt;"]
        w6["<b>One parameter</b><br/>more inputs go in an options object"]
        w1 ~~~ w2 ~~~ w3
        w4 ~~~ w5 ~~~ w6
    end

    subgraph locks["6. The agent can't lower the walls"]
        direction LR
        l1["<b>No escape hatches</b><br/>no biome-ignore or @ts-ignore outside tests"]
        l2["<b>Rules live in one place</b><br/>a project's biome.json may not change rules"]
        l3["<b>The check count can't drop</b><br/>axioms baseline fails CI"]
        l4["<b>Pinned harness</b><br/>one version bump upgrades every repo"]
        l5["<b>The gates test themselves</b><br/>the selftest plants failures each gate must catch"]
        l6["<b>Evidence, not claims</b><br/>check --json reports every gate"]
        l1 ~~~ l2 ~~~ l3
        l4 ~~~ l5 ~~~ l6
    end

    problem --> idea --> walls --> checkpoints --> lint --> locks

    classDef risk fill:#ffe3e3,stroke:#e03131,color:#1a1a1a
    classDef check fill:#d3f9d8,stroke:#2f9e44,color:#1a1a1a
    classDef model fill:#e5dbff,stroke:#7048e8,color:#1a1a1a
    classDef human fill:#d0ebff,stroke:#1c7ed6,color:#1a1a1a
    classDef unlock fill:#ffe8cc,stroke:#f76707,color:#1a1a1a
    class p1,p2,p3,a1,fail risk
    class c1,c2,a2,s1,s2,s3,s4,s5,w1,w2,w3,w4,w5,w6,l1,l2,l3,l4,l5,l6 check
    class s0 model
    class c3,s6 human
    class c4,rule unlock
```

Red marks the risk, green a deterministic check, purple the model, blue what we trust, and orange
what control unlocks. We don't trust the model. We trust the checks around it.

## Quick start

You need [bun](https://bun.sh) 1.3.6 or later and git. The workflow linters and the secret
scanner come from `brew install actionlint zizmor gitleaks`.

```bash
git clone https://github.com/Pierre-Mike/factory.git
bun factory/cli/main.ts new my-app   # stamp, pin v<version>, install, format, commit
cd my-app
bun run check       # every gate
bun run smoke       # the real worker over HTTP, then bad bodies sent to every write route
bun run e2e         # the saved browser tests, in headless chromium; pre-push runs them
bun run slice x     # add a feature slice
bun run deploy:dry  # bundle the worker and apply migrations locally (no Cloudflare account)
bun run ci:dry      # replay ci.yml on a clean clone; pre-push runs it when CI/CD files change
```

A project pins the harness as `github:Pierre-Mike/factory#vX.Y.Z`. `new` pins the tag of the CLI's
own version, so run it from a checkout of a release tag. To try an unreleased checkout, pass
`--harness file:<path>` and set `AXIOMS_ALLOW_LOCAL_HARNESS=1`, as the selftest does.

To put a project on GitHub, push `main` first, then protect it:

```bash
gh repo create <owner>/my-app --source . --remote origin --push
bunx axioms rules --apply   # the branch ruleset, and auto-merge on
```

Every change reaches `main` through a PR that passes the six CI checks. No approval is required:
agents open PRs under your login, and GitHub never counts a PR author's own approval. You review
the PR, then merge it, or queue it with `gh pr merge --auto --squash` to merge once CI is green.

Every project's CI runs `check`, `smoke`, `e2e` (the browser tests in `apps/web/e2e`),
`deploy-dry-run`, `workflow-lint` (actionlint + zizmor), `secret-scan` (gitleaks, also on every
commit via the pre-commit hook) and `pr-body` (the PR body fills every section of the PR
template). On a CI runner each scanner is downloaded at an exact
version and refused unless the archive matches the SHA256 pinned in `cli/tools.core.ts`. Every
GitHub Action is pinned by commit SHA.

A separate `.github/workflows/deploy.yml` runs `bunx axioms deploy` on every push to `main`, in a
`production` environment, with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from secrets.
`axioms new --deploy manual` (or `"axioms": { "deploy": "manual" }` in package.json) makes it run
only when started by hand. It is not in ci.yml because `axioms ci-dry-run` replays every ci.yml
job. Doctor fails when deploy.yml is missing, does not run `axioms deploy`, or lets that step be
skipped or fail, and warns when either secret is missing on GitHub.

`axioms baseline` counts the checks Biome, the tests and the notes gate report and compares them to
`gate-baseline.json`. A drop fails. After adding checks on purpose, run `axioms baseline --update`
and commit the file. The factory's own CI runs it as the `gate-baseline` job.

## How the code is shaped

An AI writes code we can trust when every piece is easy to check and every change stays small.
Two well-known ideas give us that, and the factory makes both mandatory: a tool checks them on
every commit. `harness/canon.md` has the exact rules.

### Idea 1: separate deciding from doing

Most bugs live in decisions: is this order valid, what does it cost, who may see it. We keep those
decisions away from databases, clocks and networks, so every request runs in three steps.

```mermaid
flowchart LR
    req(["a request arrives"]) --> gather["<b>Gather</b><br/>read what the decision needs:<br/>the request, saved data, the time"]
    gather -->|facts in| decide["<b>Decide</b><br/>pure logic: the same facts<br/>always give the same answer"]
    decide -->|answer out| act["<b>Act</b><br/>save the result,<br/>send the reply"]
    act --> reply(["a reply goes back"])
    gather <-.-> socket["<b>Sockets</b><br/>the real database in production,<br/>a fake one in tests"]
    act <-.-> socket

    classDef pure fill:#fff3bf,stroke:#f08c00,color:#1a1a1a
    classDef world fill:#e5dbff,stroke:#7048e8,color:#1a1a1a
    class decide pure
    class gather,act,socket world
```

Think of a judge and a clerk. The clerk fetches the files, the judge rules using only what is on
the desk, and the clerk files the verdict. The judge never leaves the room, so you can test the
judge with any pile of papers. For an AI, that means its decisions are checked with a table of
examples, in milliseconds, with the same result on every run.

The outside world plugs in through sockets. The code asks for "a database", not a specific
product, so production plugs in the real one and tests plug in a fake. This idea is known as
functional core, imperative shell, or ports and adapters.

### Idea 2: organize by feature, not by kind of file

Most projects sort code by technical role, so one feature ends up spread across the whole project.
We give each feature its own folder instead.

```mermaid
flowchart LR
    subgraph layered["Sorted by kind: one change, three folders"]
        direction TB
        c["controllers/<br/>orders, billing, users"] --- s["services/<br/>orders, billing, users"] --- d["database/<br/>orders, billing, users"]
    end
    subgraph sliced["Sorted by feature: one change, one folder"]
        direction TB
        o["<b>orders/</b><br/>route, logic, data, tests"]
        b["<b>billing/</b><br/>route, logic, data, tests"]
        b -->|through its front door only| o
    end
    layered -->|we cut this way instead| sliced

    classDef old fill:#ffe3e3,stroke:#e03131,color:#1a1a1a
    classDef slice fill:#d0ebff,stroke:#1c7ed6,color:#1a1a1a
    class c,s,d old
    class o,b slice
```

Think of meal kits. A kitchen sorted by kind keeps all the knives in one drawer and all the spices
on one shelf. A meal kit puts everything for one dish in one box. Each feature folder is a box: it
holds its own route, logic, data access and tests. Another feature reaches it only through one
public file, its front door, so features stay independent and deleting a folder deletes the
feature.

For an AI, one task means one folder. It reads less and changes less, and its mistakes stay inside
that folder. Two agents on two features don't collide, and a reviewer sees the whole change in one
place. This idea is known as vertical slice architecture.

### Why both, and why enforced

The slice is the box each feature lives in, and the sandwich is how the code inside the box runs.
Every feature has the same shape, so an AI that learned one feature knows them all. Teams usually
treat these ideas as good advice that erodes over time. Here a lint rule or a gate checks each
one, and a change that breaks them never merges.

## What is in here

| Path | What it is |
|---|---|
| `harness/biome.rules.ts` | Source of the shared Biome config. `bun run build:biome` writes `biome.shared.json`. |
| `harness/grit/` | Grit plugins: no `throw`/`await`/randomness in cores, one parameter per declared function, no `.json() as T`, no banned global reached through `globalThis`. |
| `harness/canon.md` | The rules every agent loads. `axioms sync` copies them into a project's AGENTS.md. |
| `harness/notes.md` | The Agent Note rules. `axioms sync` copies them to a project's `.agents/notes/README.md`; `axioms notes` enforces them. |
| `harness/github.rules.json` | The default branch's GitHub ruleset. `axioms rules --apply` writes it to the repo via `gh api`; `axioms doctor` fails when the live rules or auto-merge drift. |
| `harness/skills/` | Agent skills. `axioms sync` copies the directory into a project's `.claude/skills/`; `axioms doctor` fails on drift. Ships `tdd`, `peer-review` and `pull-request`. |
| `harness/claude.settings.json` | Source of a project's `.claude/settings.json`: a Claude Code permission allowlist for the project's own gate commands, nothing broader. |
| `harness/lefthook.yml` | Git hooks: secret scan, format and the notes gate on commit, conventional commit messages, `axioms check`, the CI dry run and e2e on push. |
| `cli/` | The `axioms` command. Pure logic in `*.core.ts`, file and process work in `commands/`. |
| `template/` | The app: Hono + Effect on Cloudflare Workers, D1, Vite + React + TanStack served as assets. |
| `tests/rules.test.ts` | Lints fixtures through the shared config and checks each rule fires where it should. |
| `tests/selftest.ts` | `new`, `sync`, `check`, `e2e` (passing, and failing without leaving a server behind), `slice`, `smoke`, two parallel `dev` runs, the deploy dry run and the CI dry run on a throwaway project, plus a deliberately broken workflow the CI dry run must catch and a malformed Agent Note the notes gate must reject. |
| `tests/selftest-adopt.ts` | `adopt` on a throwaway plain git repository: refusals, live hooks, sync stability, the lite `check` and its evidence report, the PR body gate and the notes gate, with no wrangler anywhere. |

## How a project uses it

A project depends on `@pierre-mike/axioms`, pinned to a release tag (`github:Pierre-Mike/factory#v0.16.1`), and owns only its app code:

- `biome.json` extends `@pierre-mike/axioms/biome` and may not add rules (`axioms doctor` checks).
- `lefthook.yml` extends the harness hooks.
- `AGENTS.md` holds a copy of `harness/canon.md` between markers; `CLAUDE.md` is `@AGENTS.md`.
- `.agents/notes/` holds the project's decisions as Agent Notes, so one agent session can find
  what an earlier one decided. Its `README.md` is a copy of `harness/notes.md`.
- `.claude/settings.json` and `.claude/skills/` are copies of `harness/claude.settings.json` and
  `harness/skills/` (`axioms doctor` checks); personal settings go in `.claude/settings.local.json`.
- `tsconfig.base.json` extends `@pierre-mike/axioms/tsconfig`.

To roll out a harness change: tag a release here, bump the dependency in the project, run
`bunx axioms sync`, then `bun run check`.

## Adopting an existing repo

`axioms adopt`, run at the root of any existing git repository, brings the lite harness there
without the app template: the gates, not the app.

```bash
cd some-existing-repo
bun ../factory/cli/main.ts adopt   # from a clone of this repo
bun run check
git add -A && git commit -m "chore: adopt the axioms harness"
```

- Adopt stamps only the skeleton: the pinned `@pierre-mike/axioms` devDependency (same rules as
  `new`, including `--harness file:<path>` plus `AXIOMS_ALLOW_LOCAL_HARNESS=1` for testing), a
  `check` script, `"axioms": { "profile": "lite" }`, a CI workflow with the `check`,
  `secret-scan` and `pr-body` jobs, the template's `.github/PULL_REQUEST_TEMPLATE.md`,
  `.fallowrc.json`, and missing `.gitignore` entries. Every synced copy (AGENTS.md canon,
  CLAUDE.md, the notes rules, `.claude/settings.json` and `.claude/skills/`, biome.json,
  lefthook.yml) comes from `axioms sync`, which adopt runs.
- The `lite` profile changes `axioms doctor`: it checks the gates adopt installs (Biome, hooks,
  agent docs, notes rules, the Claude Code settings and skills, the pinned package, must-pass
  `check`, `secret-scan` and `pr-body` steps in CI) and skips the app-shaped ones (smoke, e2e, deploy,
  the tsconfig chain, workspace references, the Effect major).
- `axioms check` skips typecheck when the repo has no root `tsconfig.json` and the test run when
  there are no test files, each with a message; adopt never writes a tsconfig. A skipped gate
  passes, and `check --json` reports it with `"skipped"` and the reason. Every other gate runs as
  in a generated project, so expect findings in code the gates now cover.
- Adopting twice refuses and points to `bunx axioms sync`; outside a git repository it refuses.
  An existing ci.yml, PR template and `.fallowrc.json` are left alone, with a warning that says
  what the gates expect of them.

## License

[Apache License 2.0](LICENSE), from v0.12.0. Versions up to v0.9.0 were published under the MIT
License. v0.10.0 and v0.11.0 were private, with all rights reserved.

The skills in `harness/skills/` adapt ideas from MIT-licensed skill libraries. Each skill's
`CREDITS.md` names them.

## Changing the factory

```bash
bun install
bun run verify     # lint, typecheck, unit tests, rule fixtures
bun run selftest   # the full loop on a generated project (needs wrangler's local runtime)
bun run lock:template  # refresh template/bun.lock to the latest matching versions, then selftest
```

`template/bun.lock` pins the versions the selftest ran against. New projects start from it, so an
upstream release cannot break the factory's CI or a fresh project until the lockfile is refreshed.
