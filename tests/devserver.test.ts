/**
 * Proves `startHealthyWrangler` survives a port that was taken between the pick and the bind. A
 * fake `wrangler` stands in for the real one: `bunx wrangler` resolves node_modules/.bin first, so
 * the helper runs exactly the command it runs in a project. The fake fails with wrangler's own
 * "Address already in use" for its first FAILURES starts, then serves /api/health on `--port`.
 */
import { afterAll, describe, expect, it } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { startHealthyWrangler } from "../cli/commands/devserver"
import { WRANGLER_ATTEMPTS } from "../cli/devserver.core"

const FAKE_WRANGLER = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from "node:fs"
const args = process.argv.slice(2)
const port = Number(args[args.indexOf("--port") + 1])
appendFileSync("starts", port + "\\n")
const starts = readFileSync("starts", "utf8").trim().split("\\n").length
if (starts <= Number(readFileSync("failures", "utf8"))) {
  console.error("✘ [ERROR] Address already in use. Please check that you are not already running a server on this address or specify a different port with --port.")
  process.exit(1)
}
Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("ok") })
`

const dirs: string[] = []

/** A directory where `bunx wrangler` finds the fake, set to fail its first `failures` starts. */
const fakeServer = (failures: number): string => {
  const dir = mkdtempSync(join(tmpdir(), "axioms-devserver-"))
  dirs.push(dir)
  const bin = join(dir, "node_modules", ".bin")
  mkdirSync(bin, { recursive: true })
  writeFileSync(join(bin, "wrangler"), FAKE_WRANGLER)
  chmodSync(join(bin, "wrangler"), 0o755)
  writeFileSync(join(dir, "package.json"), "{}")
  writeFileSync(join(dir, "failures"), String(failures))
  return dir
}

const startedPorts = (dir: string): string[] =>
  readFileSync(join(dir, "starts"), "utf8").trim().split("\n")

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe("startHealthyWrangler", () => {
  it("starts again on fresh ports when another process took the port", async () => {
    const server = fakeServer(1)
    let evidence = ""
    const started = await startHealthyWrangler({
      command: "test",
      server,
      persistTo: undefined,
      sink: (text) => {
        evidence += text
      },
    })
    try {
      expect(started.healthy).toBe(true)
      expect((await fetch(`${started.url}/api/health`)).ok).toBe(true)
      const ports = startedPorts(server)
      expect(ports).toHaveLength(2)
      expect(started.url.endsWith(`:${ports[1]}`)).toBe(true)
      expect(evidence).toContain("Address already in use")
    } finally {
      await started.service.stop()
    }
  }, 30_000)

  it("reports the failure once every attempt lost its port", async () => {
    const server = fakeServer(WRANGLER_ATTEMPTS)
    const started = await startHealthyWrangler({
      command: "test",
      server,
      persistTo: undefined,
      sink: undefined,
    })
    await started.service.stop()
    expect(started.healthy).toBe(false)
    expect(startedPorts(server)).toHaveLength(WRANGLER_ATTEMPTS)
  }, 30_000)
})
