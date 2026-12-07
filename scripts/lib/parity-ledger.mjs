/**
 * Shared rules for a parity ledger: rows of a reference product's capabilities, each either backed by
 * a named test that exists and runs, or carrying a reason. Dependency-free on purpose.
 * The comment and string scan is ported from `apps/loopclaw/tools/check-parity-ledger.mjs`.
 */
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'

const HUMAN_DECLARER = /^human\/[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Thrown when an evidence path leaves the repository root or is not an allowed file. */
export class ParityEvidencePathError extends Error {
  constructor(file, reason) {
    super(`evidence path ${JSON.stringify(file)} ${reason}`)
    this.name = 'ParityEvidencePathError'
    this.file = file
  }
}

/** Index just past the comment opening at `i`: the end of the line, or past the closing star-slash. */
function commentEnd(text, i) {
  const end = text[i + 1] === '/' ? text.indexOf('\n', i) : text.indexOf('*/', i + 2) + 2
  return end > i ? end : text.length
}

/** Index just past the string literal whose opening quote is at `i`; a backslash escapes one character. */
function stringEnd(text, i) {
  let j = i + 1
  while (j < text.length && text[j] !== text[i]) j += text[j] === '\\' ? 2 : 1
  return j + 1
}

/** Index just past the regex literal whose opening slash is at `i`, flags included. */
function regexEnd(text, i) {
  let j = i + 1
  let inClass = false
  while (j < text.length && text[j] !== '\n') {
    const char = text[j]
    if (char === '\\') j += 2
    else {
      if (char === '[') inClass = true
      else if (char === ']') inClass = false
      else if (char === '/' && !inClass) break
      j++
    }
  }
  j++
  while (j < text.length && /[a-z]/.test(text[j])) j++
  return j
}

/** Characters after which a slash starts an expression, so it opens a regex literal, not a division. */
const BEFORE_REGEX = new Set([
  '',
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '~',
  '^',
])
const KEYWORD_BEFORE_REGEX =
  /(?:^|[^\w$])(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/

/**
 * True when the slash at `i`, which opens no comment, opens a regex literal. `scanned` is the code
 * read so far, comments already blanked, one entry per UTF-16 unit.
 */
function opensRegex(scanned, i) {
  let j = i - 1
  while (j >= 0 && /\s/.test(scanned[j])) j--
  const previous = j < 0 ? '' : scanned[j]
  if (BEFORE_REGEX.has(previous)) return true
  return (
    /[\w$]/.test(previous) &&
    KEYWORD_BEFORE_REGEX.test(scanned.slice(Math.max(0, j - 7), j + 1).join(''))
  )
}

/** True when the `(` at `i` opens a `.skip(...)` or `.todo(...)` call. */
const opensNotRunCall = (text, i) =>
  /\.\s*(?:skip|todo)\s*$/.test(text.slice(Math.max(0, i - 12), i))

/**
 * When a comment, string or regex literal starts at `i`: blank it in `out` (comments always, the
 * inside of strings and regexes when `blankStrings`) and return the index just past it. Otherwise -1.
 */
function skipLiteral(text, out, i, blank, blankStrings) {
  const char = text[i]
  if (char === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
    const end = commentEnd(text, i)
    blank(i, end)
    return end
  }
  if (char === "'" || char === '"' || char === '`') {
    const end = stringEnd(text, i)
    if (blankStrings) blank(i + 1, end - 1)
    return end
  }
  if (char === '/' && opensRegex(out, i)) {
    const end = regexEnd(text, i)
    if (blankStrings) blank(i + 1, end)
    return end
  }
  return -1
}

/**
 * `text` with every comment, and every argument list of a `.skip(...)` or `.todo(...)` call, turned
 * into spaces; newlines are kept. Strings and regex literals are skipped whole; a slash opens a regex
 * literal when the code before it ends in an operator, an opening bracket or a keyword such as
 * `return`. This is a tokenizer, not a parser.
 */
function runnableCode(text, blankStrings = false) {
  // One entry per UTF-16 unit, the unit every index below counts in: a spread would split by code point.
  const out = text.split('')
  const blank = (from, to) => {
    for (let j = from; j < to; j++) if (out[j] !== '\n') out[j] = ' '
  }
  let depth = 0
  let notRunAt = -1
  let notRunDepth = -1
  let i = 0
  while (i < text.length) {
    const char = text[i]
    const skipped = skipLiteral(text, out, i, blank, blankStrings)
    if (skipped >= 0) {
      i = skipped
      continue
    }
    const next = i + 1
    if (char === '(') {
      if (notRunAt < 0 && opensNotRunCall(text, i)) [notRunAt, notRunDepth] = [i, depth]
      depth++
    } else if (char === ')' && --depth === notRunDepth) {
      blank(notRunAt, next)
      notRunAt = -1
    }
    i = next
  }
  return out.join('')
}

/** The index just past the `)` that closes the `(` at `open`, in code whose strings are blanked. */
function closingParen(code, open) {
  let depth = 0
  for (let j = open; j < code.length; j++) {
    if (code[j] === '(') depth++
    else if (code[j] === ')' && --depth === 0) return j + 1
  }
  return -1
}

/**
 * The index of the title's opening quote for the it()/test() call whose name ends at `at`, or -1.
 * `it.skipIf(cond)(...)` and `it.runIf(cond)(...)` count: they run whenever the condition allows,
 * as a live test does when its key is set.
 */
function titleQuote(code, at) {
  let i = at
  const conditional = /^\s*\.\s*(?:skipIf|runIf)\s*\(/.exec(code.slice(i, i + 64))
  if (conditional !== null) {
    i = closingParen(code, i + conditional[0].length - 1)
    if (i < 0) return -1
  }
  const open = /^\s*\(\s*(['"`])/.exec(code.slice(i, i + 256))
  return open === null ? -1 : i + open[0].length - 1
}

/** True only when `source` has a runnable it()/test() call titled `name`: not in a comment, not .skip/.todo. */
export function declaresActiveTest(source, name) {
  if (typeof name !== 'string' || name.trim() === '') return false
  // Strings are blanked so a call written inside a string literal is not found; the title is then
  // read from the original text at the position of the opening quote.
  const code = runnableCode(source, true)
  const call = /(?<![\w$.])(?:it|test)(?![\w$])/g
  for (const match of code.matchAll(call)) {
    const quote = titleQuote(code, match.index + match[0].length)
    if (quote < 0) continue
    const end = stringEnd(source, quote)
    if (source.slice(quote + 1, end - 1) === name) return true
  }
  return false
}

/** Outside when the relative path is empty, absolute, or its FIRST segment is exactly `..`. */
function leavesRoot(root, target) {
  const rel = relative(root, target)
  return rel === '' || isAbsolute(rel) || rel.split(sep)[0] === '..'
}

/** Resolves `file` under repoRoot; throws a typed error when it escapes the root or does not match `allowed`. */
export function resolveEvidenceFile(repoRoot, file, { allowed } = {}) {
  if (typeof file !== 'string' || file === '')
    throw new ParityEvidencePathError(String(file), 'is not a path')
  const target = resolve(repoRoot, file)
  if (leavesRoot(repoRoot, target))
    throw new ParityEvidencePathError(file, 'leaves the repository root')
  let real = target
  try {
    real = realpathSync(target)
  } catch {
    // A missing file is the caller's `read` to report; the lexical check above already held.
  }
  if (real !== target && leavesRoot(realpathSync(repoRoot), real)) {
    throw new ParityEvidencePathError(file, 'resolves outside the repository root')
  }
  const rel = relative(repoRoot, target).split(sep).join('/')
  if (allowed instanceof RegExp && !allowed.test(rel)) {
    throw new ParityEvidencePathError(file, 'is not an allowed evidence file')
  }
  return target
}

/** True for a real calendar date written `YYYY-MM-DD`. */
function isIsoDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function judgeShipped(id, row, { read, repoRoot, allowedEvidence }) {
  const evidence = row.evidence
  if (typeof evidence?.file !== 'string' || typeof evidence.test !== 'string') {
    return [`${id}: shipped row needs evidence { file, test }`]
  }
  let source
  try {
    source = read(resolveEvidenceFile(repoRoot, evidence.file, { allowed: allowedEvidence }))
  } catch (error) {
    if (error instanceof ParityEvidencePathError) return [`${id}: ${error.message}`]
    return [`${id}: evidence file ${evidence.file} is missing or unreadable`]
  }
  if (!declaresActiveTest(source, evidence.test)) {
    return [`${id}: ${evidence.file} has no active test titled "${evidence.test}"`]
  }
  return []
}

function judgeReason(id, row, minReasonWords) {
  const words =
    typeof row.reason === 'string' ? row.reason.trim().split(/\s+/).filter(Boolean).length : 0
  return words < minReasonWords
    ? [`${id}: reason has ${words} words, at least ${minReasonWords} required`]
    : []
}

function judgeDeclarer(id, row, today) {
  const out = []
  if (typeof row.declared_by !== 'string' || !HUMAN_DECLARER.test(row.declared_by)) {
    out.push(`${id}: declared_by must be human/<name>`)
  }
  if (!isIsoDate(row.declared_on) || (today !== undefined && row.declared_on > today)) {
    out.push(`${id}: declared_on must be a real date no later than today`)
  }
  return out
}

/**
 * Generic row rules: unique ids, a known status, shipped rows with existing evidence that declares an
 * active test, non-shipped rows with a reason of at least `minReasonWords`, optional dated human declarers
 * (`row.declared_by` / `row.declared_on`, checked on non-shipped rows when `today` is given).
 * Returns `{ counts, violations }`.
 */
export function checkLedgerRows(rows, options) {
  const { statuses, shippedStatus = 'shipped', today, minReasonWords = 8 } = options
  const { read = (path) => readFileSync(path, 'utf8') } = options
  const ctx = { read, repoRoot: options.repoRoot, allowedEvidence: options.allowedEvidence }
  const counts = Object.fromEntries(statuses.map((status) => [status, 0]))
  const violations = []
  const seen = new Set()
  for (const row of rows) {
    const id = typeof row?.id === 'string' ? row.id : JSON.stringify(row?.id)
    if (seen.has(id)) violations.push(`${id}: duplicate id`)
    seen.add(id)
    if (!statuses.includes(row?.status)) {
      violations.push(`${id}: unknown status ${JSON.stringify(row?.status)}`)
      continue
    }
    counts[row.status]++
    if (row.status === shippedStatus) {
      violations.push(...judgeShipped(id, row, ctx))
      continue
    }
    violations.push(...judgeReason(id, row, minReasonWords))
    if (today !== undefined) violations.push(...judgeDeclarer(id, row, today))
  }
  return { counts, violations }
}
