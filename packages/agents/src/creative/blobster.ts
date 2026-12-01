import { LoopZeroAgentError } from 'loopzero-sdk/errors'

/**
 * A Blobster: a small lobster mascot used as an agent's avatar or icon. The anatomy (antennae,
 * body, claws, forehead sheen and eyes) is fixed; a design names a palette and five layers of SVG
 * shapes, and `renderBlobsterSvg` compiles it into one static 256x256 SVG.
 *
 * The output is a pure function of the design: the same design renders to the same bytes, on any
 * machine, every time. Layer markup is never copied through. Each fragment is parsed, every element
 * and attribute is checked against a short allowlist, and only the checked shapes are written back.
 *
 * Geometry adapted from OpenClaw's Blobster renderer, MIT (c) 2026 OpenClaw Foundation; the notice
 * travels inside every rendered SVG.
 */
export interface BlobsterDesign {
  readonly version: 1
  /** Lowercase words joined by hyphens, at most 80 characters. */
  readonly id: string
  readonly name: string
  readonly description: string
  readonly palette: { readonly shell: string; readonly claw: string; readonly glint: string }
  readonly layers: {
    /** Always empty: a Blobster has no background. */
    readonly back: string
    readonly left_prop: string
    readonly right_prop: string
    readonly shell_overlay: string
    readonly accessory: string
  }
}

/** A rendered Blobster: the design's identity and the SVG text. */
export interface RenderedBlobster {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly svg: string
}

/** A design the renderer refuses. The message says which field or element is wrong. */
export class BlobsterDesignError extends LoopZeroAgentError {
  override readonly name = 'BlobsterDesignError'

  constructor(detail: string) {
    super(`invalid Blobster design: ${detail}`, {
      code: 'BLOBSTER_DESIGN_INVALID',
      isRetryable: false,
    })
  }
}

/** Longest design text `renderBlobsterSvg` reads. */
export const MAX_BLOBSTER_DESIGN_CHARS = 64_000

const LICENSE = `MIT License

Copyright (c) 2026 OpenClaw Foundation

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`
const BODY =
  'M60 8 C32 8 16 32 16 52 C16 72 30 90 44 95 L44 104 L54 104 L54 96 C58 97.5 62 97.5 66 96 L66 104 L76 104 L76 95 C90 90 104 72 104 52 C104 32 88 8 60 8 Z'
const LEFT = 'M20 42 C5 37 0 47 5 57 C10 67 20 62 25 52 C28 45 25 42 20 42 Z'
const RIGHT = 'M100 42 C115 37 120 47 115 57 C110 67 100 62 95 52 C92 45 95 42 100 42 Z'
const LAYERS = ['back', 'left_prop', 'right_prop', 'shell_overlay', 'accessory'] as const
const COLOR = /^#[0-9a-fA-F]{6}$/
const ID = /^[a-z0-9][a-z0-9-]*$/
const MAX_FRAGMENT_CHARS = 12_000
const MAX_ELEMENTS = 128
const MAX_DEPTH = 12
const TAGS = new Set(['g', 'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon'])
// The patterns below are anchored or scan one bounded fragment (MAX_FRAGMENT_CHARS), and each
// repeated group starts with a token the one before it cannot end with, so none backtracks badly.
/* eslint-disable security/detect-unsafe-regex */
const NUMBER = /[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/g
const NUMBER_VALUE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/
/* eslint-enable security/detect-unsafe-regex */
const NUMERIC_ATTRIBUTES = new Set([
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'width',
  'height',
  'stroke-width',
  'stroke-miterlimit',
  'stroke-dashoffset',
])
const ENUM_ATTRIBUTES: Readonly<Partial<Record<string, readonly string[]>>> = {
  'stroke-linecap': ['butt', 'round', 'square'],
  'stroke-linejoin': ['miter', 'round', 'bevel'],
  'fill-rule': ['nonzero', 'evenodd'],
  'clip-rule': ['nonzero', 'evenodd'],
}

function escapeXml(value: string): string {
  for (const character of value) {
    const code = character.charCodeAt(0)
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      (character.length === 1 && code >= 0xd800 && code <= 0xdfff) ||
      code === 0xfffe ||
      code === 0xffff
    ) {
      throw new BlobsterDesignError('text holds a character XML cannot carry')
    }
  }
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function validAttribute(name: string, value: string): boolean {
  if (name === 'fill' || name === 'stroke') return value === 'none' || COLOR.test(value)
  if (name === 'class') return /^[A-Za-z0-9_ -]+$/.test(value)
  const allowed = ENUM_ATTRIBUTES[name]
  if (allowed !== undefined) return allowed.includes(value)
  // Every numeric operand is bounded, including those inside paths and transforms.
  const numbers = value.match(NUMBER) ?? []
  if (
    numbers.some((number) => !Number.isFinite(Number(number)) || Math.abs(Number(number)) > 2_000)
  )
    return false
  if (NUMERIC_ATTRIBUTES.has(name)) return NUMBER_VALUE.test(value)
  if (name === 'opacity' || name === 'fill-opacity' || name === 'stroke-opacity') {
    return NUMBER_VALUE.test(value) && Number(value) >= 0 && Number(value) <= 1
  }
  if (name === 'd')
    return numbers.length > 0 && /^[MmZzLlHhVvCcSsQqTtAa\s,]*$/.test(value.replace(NUMBER, ''))
  if (name === 'points' || name === 'stroke-dasharray') {
    return value === 'none' || (numbers.length > 0 && /^[\s,]*$/.test(value.replace(NUMBER, '')))
  }
  if (name === 'transform')
    // eslint-disable-next-line security/detect-unsafe-regex -- each repetition starts with a function name and ends with ')', on a bounded fragment
    return /^(?:(?:translate|scale|rotate)\([\s,0-9eE.+-]+\)\s*)+$/.test(value)
  return false
}

interface ParsedElement {
  readonly tag: string
  readonly attributes: readonly (readonly [string, string])[]
  readonly children: ParsedElement[]
}

// A tag is matched at the start of what is left; its attribute groups are separated by required
// whitespace and close on a quote, so a failed match ends after one pass over the tag.
/* eslint-disable security/detect-unsafe-regex, sonarjs/regex-complexity, sonarjs/slow-regex */
const OPEN_TAG =
  /^<([A-Za-z][A-Za-z0-9]*)((?:\s+[A-Za-z][A-Za-z0-9-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/
const CLOSE_TAG = /^<\/([A-Za-z][A-Za-z0-9]*)\s*>/
const ATTRIBUTE = /([A-Za-z][A-Za-z0-9-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/g
/* eslint-enable security/detect-unsafe-regex, sonarjs/regex-complexity, sonarjs/slow-regex */

/**
 * The elements of one fragment. Only elements and whitespace may appear: text, comments, entities,
 * declarations, CDATA and processing instructions are all refused, so nothing but shapes survives.
 */
function parseFragment(source: string, layer: string): ParsedElement[] {
  const roots: ParsedElement[] = []
  const open: ParsedElement[] = []
  let rest = source
  let count = 0
  while (rest !== '') {
    const space = /^\s+/.exec(rest)
    if (space !== null) {
      rest = rest.slice(space[0].length)
      continue
    }
    const close = CLOSE_TAG.exec(rest)
    if (close !== null) {
      const current = open.pop()
      if (current?.tag !== close[1].toLowerCase()) {
        throw new BlobsterDesignError(
          `layers.${layer}: a closing tag does not match its opening tag`,
        )
      }
      rest = rest.slice(close[0].length)
      continue
    }
    const tag = OPEN_TAG.exec(rest)
    if (tag === null)
      throw new BlobsterDesignError(`layers.${layer}: only SVG shape elements are allowed`)
    const name = tag[1].toLowerCase()
    if (!TAGS.has(name))
      throw new BlobsterDesignError(`layers.${layer}: unsupported SVG element <${name}>`)
    count += 1
    if (count > MAX_ELEMENTS || open.length + 1 > MAX_DEPTH) {
      throw new BlobsterDesignError(`layers.${layer}: the fragment is too complex`)
    }
    const attributes: (readonly [string, string])[] = []
    for (const match of tag[2].matchAll(ATTRIBUTE)) {
      // An alternative that did not match leaves its group undefined, whatever the type says.
      const groups: (string | undefined)[] = [...match]
      const attribute = match[1].toLowerCase()
      const value = groups[2] ?? groups[3] ?? ''
      if (attributes.some(([seen]) => seen === attribute) || !validAttribute(attribute, value)) {
        throw new BlobsterDesignError(`layers.${layer}: unsupported SVG attribute ${attribute}`)
      }
      attributes.push([attribute, value])
    }
    const element: ParsedElement = { tag: name, attributes, children: [] }
    const parent = open.at(-1)
    if (parent === undefined) roots.push(element)
    else parent.children.push(element)
    if (tag[3] !== '/') open.push(element)
    rest = rest.slice(tag[0].length)
  }
  if (open.length > 0) throw new BlobsterDesignError(`layers.${layer}: an element is never closed`)
  return roots
}

function serialize(element: ParsedElement): string {
  const attributes = element.attributes
    .map(([name, value]) => ` ${name}="${escapeXml(value)}"`)
    .join('')
  return `<${element.tag}${attributes}>${element.children.map(serialize).join('')}</${element.tag}>`
}

function renderFragment(source: string, layer: string): string {
  return parseFragment(source, layer).map(serialize).join('')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[], where: string): void {
  const extra = Object.keys(value).find((key) => !keys.includes(key))
  if (extra !== undefined)
    throw new BlobsterDesignError(`${where} has an unknown field ${JSON.stringify(extra)}`)
}

function text(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== 'string' || value.length < min || value.length > max) {
    throw new BlobsterDesignError(
      `${field} must be a string of ${String(min)} to ${String(max)} characters`,
    )
  }
  return value
}

/** The design as a checked object; throws `BlobsterDesignError` naming the first wrong field. */
export function parseBlobsterDesign(value: unknown): BlobsterDesign {
  if (!isRecord(value)) throw new BlobsterDesignError('the design must be a JSON object')
  onlyKeys(value, ['version', 'id', 'name', 'description', 'palette', 'layers'], 'the design')
  if (value.version !== 1) throw new BlobsterDesignError('version must be 1')
  const id = text(value.id, 'id', 1, 80)
  if (!ID.test(id) || id.endsWith('-') || id.includes('--'))
    throw new BlobsterDesignError('id must be lowercase words joined by hyphens')
  const { palette, layers } = value
  if (!isRecord(palette)) throw new BlobsterDesignError('palette must be an object')
  onlyKeys(palette, ['shell', 'claw', 'glint'], 'palette')
  for (const key of ['shell', 'claw', 'glint'] as const) {
    if (typeof palette[key] !== 'string' || !COLOR.test(palette[key])) {
      throw new BlobsterDesignError(`palette.${key} must be a #RRGGBB color`)
    }
  }
  if (!isRecord(layers)) throw new BlobsterDesignError('layers must be an object')
  onlyKeys(layers, LAYERS, 'layers')
  for (const key of LAYERS) text(layers[key], `layers.${key}`, 0, MAX_FRAGMENT_CHARS)
  if (layers.back !== '')
    throw new BlobsterDesignError('layers.back must be empty: a Blobster has no background')
  return value as unknown as BlobsterDesign
}

function readDesign(source: string | BlobsterDesign): unknown {
  if (typeof source !== 'string') return source
  const raw = source.trim()
  const json = raw.startsWith('```json') && raw.endsWith('```') ? raw.slice(7, -3).trim() : raw
  if (json.length > MAX_BLOBSTER_DESIGN_CHARS) {
    throw new BlobsterDesignError(
      `the design is longer than ${String(MAX_BLOBSTER_DESIGN_CHARS)} characters`,
    )
  }
  try {
    return JSON.parse(json) as unknown
  } catch (error) {
    throw new BlobsterDesignError(
      `the design is not JSON (${error instanceof Error ? error.message : String(error)})`,
    )
  }
}

/**
 * Checks a Blobster design (JSON text, optionally fenced as a ```json block, or the parsed object)
 * and renders its static SVG. Throws `BlobsterDesignError` for anything outside the design guide:
 * an unknown field, a color that is not `#RRGGBB`, a background, an element other than `g`, `path`,
 * `circle`, `ellipse`, `rect`, `line`, `polyline` or `polygon`, an attribute outside the allowlist,
 * or a number beyond 2000.
 *
 * @example
 * ```ts
 * const { svg } = renderBlobsterSvg(readFileSync('design.json', 'utf8'))
 * ```
 */
export function renderBlobsterSvg(source: string | BlobsterDesign): RenderedBlobster {
  const design = parseBlobsterDesign(readDesign(source))
  const layer = (key: (typeof LAYERS)[number]): string => renderFragment(design.layers[key], key)
  const { shell, claw, glint } = design.palette
  // The body clip keeps an outfit inside the silhouette, so a weak design cannot turn the avatar into a square.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="-12 -18 144 144" role="img">
<metadata>${escapeXml(LICENSE)}</metadata>
<title>${escapeXml(design.name)}</title><desc>${escapeXml(design.description)}</desc>
<defs><clipPath id="blobster-body-clip"><path d="${BODY}"/></clipPath></defs>
<g stroke="${shell}" stroke-width="4" stroke-linecap="round" fill="none"><path d="M46 14 Q38 4 31 7"/><path d="M74 14 Q82 4 89 7"/></g>
<g>${layer('left_prop')}<path d="${LEFT}" fill="${claw}"/></g>
<g>${layer('right_prop')}<path d="${RIGHT}" fill="${claw}"/></g>
<path d="${BODY}" fill="${shell}"/>
<g clip-path="url(#blobster-body-clip)">${layer('shell_overlay')}</g>
<ellipse cx="48" cy="28" rx="20" ry="11" fill="#ffffff" opacity="0.1"/>
<g>${layer('accessory')}</g>
<g><circle cx="45" cy="32" r="5.5" fill="#0a1014"/><circle cx="75" cy="32" r="5.5" fill="#0a1014"/><circle cx="46.5" cy="30.5" r="2.2" fill="${glint}"/><circle cx="76.5" cy="30.5" r="2.2" fill="${glint}"/></g>
</svg>`
  return { id: design.id, name: design.name, description: design.description, svg }
}
