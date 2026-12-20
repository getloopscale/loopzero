#!/usr/bin/env node
// Renders a Blobster design file to an SVG, or to a PNG through a converter already on the machine.
//
//   node render-blobster.mjs <design.json | -> --out <file.svg | file.png> [--json]
//
// The SVG comes from `renderBlobsterSvg` in loopzero-agents, so the same design always renders to
// the same bytes. A PNG is drawn from that SVG by `rsvg-convert` or ImageMagick's `magick`; the
// package carries no rasterizer of its own.

import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, extname, resolve } from 'node:path'

import { renderBlobsterSvg } from 'loopzero-agents/tools'

const MAX_DESIGN_BYTES = 256_000

function fail(message, code = 1) {
  process.stderr.write(`render-blobster: ${message}\n`)
  process.exit(code)
}

function parseArgs(argv) {
  const options = { design: undefined, out: undefined, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--json') options.json = true
    else if (arg === '--out') {
      options.out = argv[index + 1]
      index += 1
    } else if (options.design === undefined) options.design = arg
    else fail(`unexpected argument ${JSON.stringify(arg)}`, 2)
  }
  if (!options.design || !options.out) {
    fail('usage: render-blobster.mjs <design.json | -> --out <file.svg | file.png> [--json]', 2)
  }
  return options
}

function readDesign(path) {
  const bytes = path === '-' ? readFileSync(0) : readFileSync(path)
  if (bytes.byteLength > MAX_DESIGN_BYTES)
    fail(`the design is larger than ${MAX_DESIGN_BYTES} bytes`)
  return bytes.toString('utf8')
}

/** The PNG bytes of `svg` from the first converter found, or a failure naming both. */
function rasterize(svg) {
  const converters = [
    ['rsvg-convert', ['--width', '256', '--height', '256', '--format', 'png']],
    ['magick', ['-background', 'none', 'svg:-', '-resize', '256x256', 'png:-']],
  ]
  for (const [command, args] of converters) {
    const run = spawnSync(command, args, { input: svg, maxBuffer: 16 * 1024 * 1024 })
    if (run.error?.code === 'ENOENT') continue
    if (run.error) fail(`${command} could not run: ${run.error.message}`)
    if (run.status !== 0) fail(`${command} failed: ${run.stderr.toString().trim()}`)
    return run.stdout
  }
  return fail(
    'a PNG needs rsvg-convert or ImageMagick (magick) on PATH, and neither was found; render the .svg instead',
  )
}

const options = parseArgs(process.argv.slice(2))
const out = resolve(options.out)
const format = extname(out).toLowerCase()
if (format !== '.svg' && format !== '.png') fail('--out must end with .svg or .png', 2)

let rendered
try {
  rendered = renderBlobsterSvg(readDesign(options.design))
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
}
const payload = format === '.png' ? rasterize(rendered.svg) : Buffer.from(rendered.svg, 'utf8')
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, payload)

if (options.json) {
  const { id, name, description } = rendered
  process.stdout.write(
    `${JSON.stringify({ id, name, description, out, format: format.slice(1), bytes: payload.byteLength })}\n`,
  )
} else {
  process.stdout.write(`Name: ${rendered.name}\nOutput: ${out}\nBytes: ${payload.byteLength}\n`)
}
