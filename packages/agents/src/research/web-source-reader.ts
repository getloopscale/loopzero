/**
 * The page reader a host passes to deep research when it has no reader of its own: an SSRF-screened
 * fetch (the same `screenedFetch` behind `web_fetch`), a plain-text rendering of HTML, and the text
 * of a PDF through the extraction of `read_pdf` (`loopzero-sdk-tools`), so no second PDF parser is
 * carried here.
 */
/* eslint-disable security/detect-non-literal-fs-filename --
   the only paths are a private temporary directory made here and the one file written in it */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { LoopZeroAgentError } from 'loopzero-sdk/errors'
import { screenedFetch, type ScreenedFetchOptions } from 'loopzero-sdk-tools'
import { createReadPdfTool } from 'loopzero-sdk-tools/read-pdf'

import type { ResearchPage, ResearchReadSource } from './research-types.js'

export interface CreateWebSourceReaderOptions {
  /** The fetch the request goes through. Default the global `fetch`. */
  readonly fetchImpl?: typeof fetch
  /** The DNS lookup the SSRF screen resolves a host with. Default the system resolver. */
  readonly lookup?: ScreenedFetchOptions['lookup']
  /** The largest body read from one page; the rest is cut. Default 2 000 000 bytes. */
  readonly maxBytes?: number
  /** The largest PDF read; a larger one is refused, since a cut PDF cannot be parsed. Default 10 MiB. */
  readonly maxPdfBytes?: number
  /**
   * The engine that turns PDF bytes into text. Default: `read_pdf`'s own, the optional peer
   * `unpdf`; without it a PDF source is refused with `pdf_engine_missing` and the install command.
   */
  readonly extractPdfText?: PdfTextExtractor
}

/** PDF bytes in, page count and text out: the engine contract of `read_pdf`. */
export type PdfTextExtractor = (bytes: Uint8Array) => Promise<{ pages: number; text: string }>

/** A page that could not be read: a refused host, an error status or a body that is not text. */
export class ResearchSourceError extends LoopZeroAgentError {
  override readonly name = 'ResearchSourceError'
  readonly url: string

  constructor(
    url: string,
    detail: string,
    options: { cause?: unknown; isRetryable?: boolean } = {},
  ) {
    super(`${url}: ${detail}`, {
      code: 'RESEARCH_SOURCE_UNREADABLE',
      isRetryable: options.isRetryable ?? false,
      ...(options.cause === undefined ? {} : { cause: options.cause }),
    })
    this.url = url
  }
}

const DEFAULT_MAX_BYTES = 2_000_000
const DEFAULT_MAX_PDF_BYTES = 10 * 1024 * 1024
const PDF_TYPE = 'application/pdf'
const PDF_MAGIC = '%PDF-'
const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml'])
const TEXT_TYPES = new Set([
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
])

/**
 * A {@link ResearchReadSource} over `screenedFetch`: private and loopback hosts are refused, every
 * redirect is screened again, an HTML page is reduced to its text and `<title>`, and a PDF
 * (`application/pdf`, or a body that starts with `%PDF-`) to its text. Rejects with
 * {@link ResearchSourceError} for a status other than 2xx, a content type that is neither text nor
 * PDF, a PDF over `maxPdfBytes`, or one whose text cannot be extracted.
 */
export function createWebSourceReader(
  options: CreateWebSourceReaderOptions = {},
): ResearchReadSource {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
  const maxPdfBytes = options.maxPdfBytes ?? DEFAULT_MAX_PDF_BYTES
  return async (url, signal) => {
    let response: Response
    try {
      response = await screenedFetch(url, {
        ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
        ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
        signal,
      })
    } catch (error) {
      signal.throwIfAborted()
      const detail = error instanceof Error ? error.message : String(error)
      throw new ResearchSourceError(url, `fetch failed (${detail})`, {
        cause: error,
        isRetryable: true,
      })
    }
    if (!response.ok) {
      await response.body?.cancel()
      throw new ResearchSourceError(url, `HTTP ${String(response.status)}`, {
        isRetryable: response.status >= 500,
      })
    }
    const type = mediaType(response.headers.get('content-type'))
    const isHtml = HTML_TYPES.has(type)
    if (type === PDF_TYPE || type === 'application/octet-stream' || type === '') {
      const { bytes, cut } = await readBytes(response, maxPdfBytes)
      if (startsWithPdfMagic(bytes)) {
        if (cut) {
          throw new ResearchSourceError(url, `the PDF is larger than ${String(maxPdfBytes)} bytes`)
        }
        return pdfToPage(url, bytes, maxPdfBytes, options.extractPdfText)
      }
      if (type === PDF_TYPE) throw new ResearchSourceError(url, 'the body is not a PDF')
      throw new ResearchSourceError(url, `content type ${JSON.stringify(type)} is not text`)
    }
    if (!isHtml && !TEXT_TYPES.has(type)) {
      await response.body?.cancel()
      throw new ResearchSourceError(url, `content type ${JSON.stringify(type)} is not text`)
    }
    const body = new TextDecoder().decode((await readBytes(response, maxBytes)).bytes)
    return isHtml ? htmlToPage(body) : { text: body }
  }
}

function startsWithPdfMagic(bytes: Uint8Array): boolean {
  return String.fromCharCode(...bytes.subarray(0, PDF_MAGIC.length)) === PDF_MAGIC
}

/**
 * The text of a PDF, extracted by `read_pdf` itself: the bytes go to a private temporary directory
 * that the tool reads as its project root, and the directory is removed afterwards.
 */
async function pdfToPage(
  url: string,
  bytes: Uint8Array,
  maxBytes: number,
  extractText: PdfTextExtractor | undefined,
): Promise<ResearchPage> {
  const directory = await mkdtemp(join(tmpdir(), 'loopzero-research-pdf-'))
  try {
    await writeFile(join(directory, 'source.pdf'), bytes, { mode: 0o600 })
    const tool = createReadPdfTool({
      projectRoot: directory,
      maxBytes,
      ...(extractText === undefined ? {} : { extractText }),
    })
    const raw = await tool.handler({ path: 'source.pdf' }, undefined)
    const result = JSON.parse(typeof raw === 'string' ? raw : JSON.stringify(raw)) as {
      ok: boolean
      text?: string
      error?: string
      message?: string
      install?: string
    }
    if (!result.ok || typeof result.text !== 'string') {
      const detail = [
        result.error ?? 'pdf_unreadable',
        result.message,
        result.install && `install it with: ${result.install}`,
      ]
        .filter((part) => typeof part === 'string' && part.length > 0)
        .join(': ')
      throw new ResearchSourceError(url, `the PDF text cannot be read (${detail})`)
    }
    return { text: result.text }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function mediaType(header: string | null): string {
  const value = header ?? ''
  const end = value.indexOf(';')
  return (end === -1 ? value : value.slice(0, end)).trim().toLowerCase()
}

/** The body up to `maxBytes`; `cut` says whether more was left unread. */
async function readBytes(
  response: Response,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  if (response.body === null) return { bytes: new Uint8Array(0), cut: false }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  let cut = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const room = maxBytes - size
    chunks.push(value.byteLength > room ? value.subarray(0, room) : value)
    size += Math.min(value.byteLength, room)
    if (value.byteLength > room || size >= maxBytes) {
      cut = value.byteLength > room || !(await reader.read()).done
      await reader.cancel()
      break
    }
  }
  const joined = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    joined.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes: joined, cut }
}

const DROPPED_ELEMENTS = ['script', 'style', 'noscript', 'svg', 'template', 'head', 'title']
const BLOCK_ELEMENTS = new Set([
  ...['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'nav', 'aside'],
  ...['li', 'ul', 'ol', 'tr', 'table', 'br', 'hr', 'blockquote', 'pre', 'dd', 'dt'],
  ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
])
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  rsquo: '\u2019',
  lsquo: '\u2018',
  rdquo: '\u201d',
  ldquo: '\u201c',
}
const HORIZONTAL_SPACE = /[ \t\f\v\u00a0]+/g

/** The text and title of an HTML document: scripts, styles and markup removed, block elements as line breaks. */
export function htmlToPage(html: string): ResearchPage {
  const title = titleOf(html)
  let body = removeBetween(html, '<!--', '-->')
  for (const element of DROPPED_ELEMENTS) body = removeElement(body, element)
  const text = decodeEntities(replaceTags(body))
    .split('\n')
    .map((line) => line.replace(HORIZONTAL_SPACE, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n')
  return title === undefined ? { text } : { text, title }
}

function titleOf(html: string): string | undefined {
  const lower = html.toLowerCase()
  const open = lower.indexOf('<title')
  const start = open === -1 ? -1 : lower.indexOf('>', open)
  const end = start === -1 ? -1 : lower.indexOf('</title', start)
  if (end === -1) return undefined
  const title = decodeEntities(html.slice(start + 1, end))
    .replace(/\s+/g, ' ')
    .trim()
  return title.length === 0 ? undefined : title
}

/** Every tag replaced: a block element by a line break, any other by a space. */
function replaceTags(html: string): string {
  let out = ''
  let from = 0
  for (;;) {
    const open = html.indexOf('<', from)
    if (open === -1) return out + html.slice(from)
    const close = html.indexOf('>', open)
    if (close === -1) return out + html.slice(from)
    const name = /^\/?([a-z][a-z0-9]*)/i.exec(html.slice(open + 1, close))?.[1]?.toLowerCase()
    out += html.slice(from, open) + (name !== undefined && BLOCK_ELEMENTS.has(name) ? '\n' : ' ')
    from = close + 1
  }
}

/** Every span from `open` to `close` (inclusive, case-insensitive) replaced by a space. */
function removeBetween(html: string, open: string, close: string): string {
  const lower = html.toLowerCase()
  let out = ''
  let from = 0
  for (;;) {
    const start = lower.indexOf(open, from)
    if (start === -1) return out + html.slice(from)
    const end = lower.indexOf(close, start + open.length)
    out += `${html.slice(from, start)} `
    if (end === -1) return out
    from = end + close.length
  }
}

/** Every `<name ...>...</name>` element replaced by a space; `<header>` is not `<head>`. */
function removeElement(html: string, name: string): string {
  const lower = html.toLowerCase()
  const open = `<${name}`
  let out = ''
  let from = 0
  for (;;) {
    const start = lower.indexOf(open, from)
    if (start === -1) return out + html.slice(from)
    if (/[a-z0-9-]/.test(lower.charAt(start + open.length))) {
      out += html.slice(from, start + open.length)
      from = start + open.length
      continue
    }
    const end = lower.indexOf(`</${name}`, start)
    const endClose = end === -1 ? -1 : lower.indexOf('>', end)
    out += `${html.slice(from, start)} `
    if (endClose === -1) return out
    from = endClose + 1
  }
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return codePoint(Number.parseInt(entity.slice(2), 16), whole)
    }
    if (entity.startsWith('#')) return codePoint(Number.parseInt(entity.slice(1), 10), whole)
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole
  })
}

function codePoint(value: number, fallback: string): string {
  return Number.isFinite(value) && value > 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : fallback
}
