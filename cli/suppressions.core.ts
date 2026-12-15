/**
 * No suppression comments in app code. A `biome-ignore` switches off any lint rule, and
 * `@ts-expect-error`/`@ts-expect-error`/`@ts-nocheck` switch off the type checker, so one comment would
 * defeat a gate. Tests may still use them, and the generated files named below are skipped. Pure:
 * takes file contents, returns one line per suppression found.
 *
 * Every comment counts, wherever the directive sits in it: after `//`, after `/*`, and on any line
 * inside a block comment, with or without a leading `*`.
 */
const DIRECTIVE = /(biome-ignore(?:-all|-start|-end)?|@ts-(?:ignore|expect-error|nocheck))\b/

/**
 * Tests, and the files a tool writes: TanStack Router's route tree and wrangler's env types. Any
 * other `*.gen.ts` is checked, so a name cannot buy an exemption.
 */
const EXEMPT = /(\.(test|spec)\.tsx?|(^|\/)routeTree\.gen\.ts|(^|\/)worker-configuration\.d\.ts)$/

export interface SourceFile {
  readonly path: string
  readonly text: string
}

interface CommentScan {
  readonly comment: string
  readonly inBlock: boolean
}

/**
 * The comment text on one line, given whether a block comment is open when the line starts.
 * Strings are not parsed, so `"//"` inside a string starts a comment here: that can only add a
 * finding, never hide one.
 */
const commentText = (input: { readonly line: string; readonly inBlock: boolean }): CommentScan => {
  const parts: string[] = []
  let rest = input.line
  let inBlock = input.inBlock
  while (rest !== "") {
    if (inBlock) {
      const end = rest.indexOf("*/")
      if (end === -1) return { comment: [...parts, rest].join(" "), inBlock: true }
      parts.push(rest.slice(0, end))
      rest = rest.slice(end + 2)
      inBlock = false
      continue
    }
    const line = rest.indexOf("//")
    const block = rest.indexOf("/*")
    if (line === -1 && block === -1) break
    if (block === -1 || (line !== -1 && line < block)) {
      parts.push(rest.slice(line + 2))
      break
    }
    rest = rest.slice(block + 2)
    inBlock = true
  }
  return { comment: parts.join(" "), inBlock }
}

const scanFile = (file: SourceFile): string[] =>
  file.text.split("\n").reduce<{ readonly found: string[]; readonly inBlock: boolean }>(
    (state, line, index) => {
      const scan = commentText({ line, inBlock: state.inBlock })
      const directive = scan.comment.match(DIRECTIVE)?.[1]
      return {
        found:
          directive === undefined
            ? state.found
            : [...state.found, `${file.path}:${index + 1} ${directive}`],
        inBlock: scan.inBlock,
      }
    },
    { found: [], inBlock: false },
  ).found

export const findSuppressions = (files: ReadonlyArray<SourceFile>): string[] =>
  files.filter((file) => !EXEMPT.test(file.path)).flatMap(scanFile)
