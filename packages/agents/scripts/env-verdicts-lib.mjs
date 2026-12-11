/**
 * B-066 — the readers behind `scripts/check-env-verdicts.mjs`, separated so they can be tested.
 *
 * Parsimony ladder (`rules/parsimony-ladder.md`), walked before writing:
 *
 *   1. Does this need to exist? YES — FR-005 needs a two-way comparison and nothing here does it.
 *   2. Stdlib? YES, entirely — `node:fs` and `node:path`. No dependency is added.
 *   3. Native feature? A regex over source text, not a TypeScript program. See below.
 *   5. One line? No, but every function here is one responsibility and under 40 lines.
 *
 * ## Why a regex and not the TypeScript compiler
 *
 * A type-aware pass (ts-morph, the TS compiler API) would resolve imported constants and template
 * names too. It costs a dependency, a build step, and minutes of CI, to cover ZERO cases measured in
 * this repository. The two indirections that exist resolve inside their own file: a name held in a
 * const, and a loop over a const list of literal names (`clientEnv` in
 * `src/sandbox-backends/ssh-sandbox.ts`).
 *
 * The honest cost of that choice is a known blind spot, and ADR-2 pays for it: an indirection this
 * cannot resolve is reported as UNRESOLVED and FAILS the gate. It is never skipped. A gate whose
 * blind spot is silent stops being a gate the first time somebody writes past it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

/** `process.env.NAME` — the dotted form. */
const DOTTED = /process\.env\.(\w+)/g

/**
 * `process.env[ ... ]` — whatever is between the brackets, classified in CODE rather than by
 * lookahead.
 *
 * The first version used three overlapping regexes with negative lookaheads doing the
 * classification, and `sonarjs/slow-regex` was right to refuse it: nested quantifiers behind a
 * lookahead backtrack super-linearly, and this runs over every source file in the package. One
 * capture plus three `if`s is both linear and legible — the classification was always code's job.
 */
const BRACKET = /process\.env\[([^\]]*)\]/g

/** `const IDENT = 'VALUE'`, with or without `export`. */
const CONST_DECL = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*['"]([^'"]+)['"]/g

/** `const IDENT = [ ... ]`, with or without `export`; the items are classified in code. */
const ARRAY_DECL = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*\[([^\]]*)\]/g

/** `for (const IDENT of LIST) {`: the loop whose binding a bracket read may use. */
const FOR_OF = /for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)\s*\)\s*\{/g

/** One array item that is a quoted literal. */
const QUOTED_ITEM = /^['"](\w+)['"]$/

/** A bracket body that is a quoted literal: `process.env['NAME']`. */
const QUOTED = /^\s*['"](\w+)['"]\s*$/

/** A bracket body that is a bare identifier: `process.env[NAME]`. */
const IDENTIFIER = /^\s*([A-Za-z_$][\w$]*)\s*$/

function sourceFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) walk(path)
      else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(path)
    }
  }
  walk(root)
  return out.sort()
}

/**
 * Every `const NAME = ['A', 'B']` in one file whose items are ALL quoted literals. One spread, call
 * or identifier among the items makes the list open, so it is left out and a read through it stays
 * unresolved.
 */
function literalLists(text) {
  const lists = new Map()
  for (const m of text.matchAll(ARRAY_DECL)) {
    const items = m[2]
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '')
    const names = items.map((item) => QUOTED_ITEM.exec(item)?.[1])
    if (names.length > 0 && names.every((name) => name !== undefined)) lists.set(m[1], names)
  }
  return lists
}

/** The index just past the `}` that closes the block opened at `open`, or the end of the text. */
function blockEnd(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return i + 1
    }
  }
  return text.length
}

/**
 * Every `for (const key of LIST) { ... }` in one file, with the span of its block. Braces are
 * counted without reading strings, so a lone brace inside a string literal in the loop body moves
 * the end of the span; the resolution then fails or succeeds on the wrong span, and the tests pin
 * the shapes this repository writes.
 */
function forOfLoops(text) {
  const loops = []
  for (const m of text.matchAll(FOR_OF)) {
    const open = m.index + m[0].length - 1
    loops.push({ binding: m[1], list: m[2], start: open, end: blockEnd(text, open) })
  }
  return loops
}

/** The innermost loop around `index` that binds `name`, or `undefined`. */
function enclosingLoop(loops, name, index) {
  let found
  for (const loop of loops) {
    if (loop.binding !== name || index < loop.start || index >= loop.end) continue
    if (found === undefined || loop.start > found.start) found = loop
  }
  return found
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length
}

/**
 * Every environment variable the tree reads, plus the reads it could not resolve.
 *
 * An unreadable file RAISES rather than contributing nothing. Reporting "0 reads found" for a file
 * nobody could open is indistinguishable from a clean tree, which is the swallowed-error shape
 * `rules/error-handling.md` § 2 forbids.
 */
/**
 * Every environment read in ONE file, classified.
 *
 * Split from `scanEnvReads` because they answer different questions — "what does this file read?"
 * and "what does the tree read?" — and because the combined function reached a cognitive complexity
 * of 20 against a limit of 15. The limit was right: walking a directory and classifying a bracket
 * body have nothing to do with each other, and reading them interleaved is what made the combined
 * version hard to follow.
 */
function scanOneFile(text, where, names, unresolved) {
  const consts = new Map()
  for (const m of text.matchAll(CONST_DECL)) consts.set(m[1], m[2])
  const scope = { consts, lists: literalLists(text), loops: forOfLoops(text) }

  for (const m of text.matchAll(DOTTED)) names.add(m[1])

  for (const m of text.matchAll(BRACKET)) {
    const body = m[1]
    const at = `${where}:${lineOf(text, m.index)}`

    const quoted = QUOTED.exec(body)
    if (quoted) {
      names.add(quoted[1])
      continue
    }

    const ident = IDENTIFIER.exec(body)
    if (!ident) {
      // ADR-2: never a skip. A blind spot that passes silently is how a gate stops being one.
      unresolved.push(`${at} — process.env[${body.trim()}] is not a literal this gate can resolve`)
      continue
    }

    const resolved = resolveIdentifier(ident[1], m.index, scope)
    if (resolved === undefined) {
      unresolved.push(`${at} — process.env[${ident[1]}] resolves to no const in this file`)
    } else {
      for (const name of resolved) names.add(name)
    }
  }
}

/**
 * The names an identifier inside `process.env[...]` stands for, or `undefined`: a same-file const
 * holding one name, or the binding of a loop over a same-file list of literal names.
 */
function resolveIdentifier(name, index, { consts, lists, loops }) {
  const value = consts.get(name)
  if (value !== undefined) return [value]
  const loop = enclosingLoop(loops, name, index)
  return loop === undefined ? undefined : lists.get(loop.list)
}

/**
 * Every environment variable the tree reads, plus the reads it could not resolve.
 *
 * An unreadable file RAISES rather than contributing nothing. Reporting "0 reads found" for a file
 * nobody could open is indistinguishable from a clean tree, which is the swallowed-error shape
 * `rules/error-handling.md` § 2 forbids.
 */
export function scanEnvReads(root) {
  const names = new Set()
  const unresolved = []

  for (const file of sourceFiles(root)) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch (cause) {
      throw new Error(`cannot read ${file}: the scan cannot report a clean tree it did not see`, {
        cause,
      })
    }
    scanOneFile(text, relative(root, file), names, unresolved)
  }

  return { names: [...names].sort(), unresolved }
}

/** The two-way comparison. Neither direction of drift is silent (FR-005). */
export function compareAgainstList(read, declared) {
  const readSet = new Set(read)
  const declaredSet = new Set(declared)
  const readButUndeclared = [...readSet].filter((n) => !declaredSet.has(n)).sort()
  const declaredButUnread = [...declaredSet].filter((n) => !readSet.has(n)).sort()
  return {
    ok: readButUndeclared.length === 0 && declaredButUnread.length === 0,
    readButUndeclared,
    declaredButUnread,
  }
}

const SECTION = '## Environment variables'

/**
 * The declared list, read from the README's table.
 *
 * An ABSENT section raises; it does not return `[]`. Collapsing the two would make deleting the
 * whole section the cheapest way to pass the gate.
 */
export function readDeclaredList(readmePath) {
  const text = readFileSync(readmePath, 'utf8')
  const start = text.indexOf(SECTION)
  if (start === -1) {
    throw new Error(
      `${readmePath}: the '${SECTION}' section is missing — an absent list is not an empty one`,
    )
  }
  const rest = text.slice(start + SECTION.length)
  const end = rest.search(/^## /m)
  const body = end === -1 ? rest : rest.slice(0, end)
  const names = []
  for (const m of body.matchAll(/^\|\s*`([A-Z_][A-Z0-9_]*)`\s*\|/gm)) names.push(m[1])
  return names
}
