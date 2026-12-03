import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  BlobsterDesignError,
  renderBlobsterSvg,
  type BlobsterDesign,
} from '../../src/creative/blobster.js'
import { CREATIVE_SKILL_NAMES, creativeSkillsDir } from '../../src/creative/creative-skills.js'

const design: BlobsterDesign = {
  version: 1,
  id: 'radar-watch',
  name: 'Radar Watch',
  description: 'A cobalt-blue Blobster in a dispatch vest holding a signal dish.',
  palette: { shell: '#3b6ea8', claw: '#285185', glint: '#d9f2ff' },
  layers: {
    back: '',
    left_prop: '',
    right_prop:
      '<path d="M104 54 L110 30" fill="none" stroke="#526071" stroke-width="3" stroke-linecap="round"/><circle cx="112" cy="24" r="9" fill="#e2ecf5" stroke="#526071" stroke-width="2"/>',
    shell_overlay:
      '<g transform="translate(0 1)"><path d="M20 52 Q60 62 100 52 L100 96 L20 96 Z" fill="#1d2b3a"/></g>',
    accessory: '',
  },
}
const withLayer = (layer: keyof BlobsterDesign['layers'], markup: string): BlobsterDesign => ({
  ...design,
  layers: { ...design.layers, [layer]: markup },
})

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('renderBlobsterSvg', () => {
  it('renders byte-identical SVG for the same design, as text or as an object', () => {
    const first = renderBlobsterSvg(JSON.stringify(design)).svg
    const second = renderBlobsterSvg(`\`\`\`json\n${JSON.stringify(design, null, 2)}\n\`\`\``).svg
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true)
    expect(renderBlobsterSvg(design).svg).toBe(first)
  })

  it('rebuilds layer shapes from their checked attributes instead of copying the markup', () => {
    const { svg } = renderBlobsterSvg(
      withLayer('accessory', "<circle  cx='60' cy='4' r='3' fill='#ffcc00' />"),
    )
    expect(svg).toContain('<g><circle cx="60" cy="4" r="3" fill="#ffcc00"></circle></g>')
    expect(svg).toContain(
      '<g clip-path="url(#blobster-body-clip)"><g transform="translate(0 1)"><path d="M20 52 Q60 62 100 52 L100 96 L20 96 Z" fill="#1d2b3a"></path></g></g>',
    )
    expect(
      svg.startsWith(
        '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="-12 -18 144 144" role="img">',
      ),
    ).toBe(true)
  })

  it('escapes the name and description it writes into the SVG', () => {
    const { svg } = renderBlobsterSvg({
      ...design,
      name: 'Tom & <Jerry>',
      description: 'Says "hi".',
    })
    expect(svg).toContain('<title>Tom &amp; &lt;Jerry&gt;</title><desc>Says &quot;hi&quot;.</desc>')
  })

  it.each([
    [
      'a script element',
      withLayer('accessory', '<script>alert(1)</script>'),
      'unsupported SVG element <script>',
    ],
    ['text content', withLayer('accessory', '<g>hello</g>'), 'only SVG shape elements'],
    ['a comment', withLayer('accessory', '<!-- x --><circle r="1"/>'), 'only SVG shape elements'],
    [
      'an event attribute',
      withLayer('accessory', '<circle r="1" onload="x()"/>'),
      'unsupported SVG attribute onload',
    ],
    [
      'a url paint',
      withLayer('accessory', '<circle r="1" fill="url(#a)"/>'),
      'unsupported SVG attribute fill',
    ],
    ['a huge number', withLayer('accessory', '<circle r="2001"/>'), 'unsupported SVG attribute r'],
    ['an unclosed element', withLayer('accessory', '<g><circle r="1"/>'), 'never closed'],
    ['a mismatched closing tag', withLayer('accessory', '<g></path>'), 'does not match'],
    [
      'a background',
      withLayer('back', '<rect width="10" height="10"/>'),
      'layers.back must be empty',
    ],
    ['a named color', { ...design, palette: { ...design.palette, shell: 'red' } }, 'palette.shell'],
    [
      'an unknown field',
      { ...design, extra: true } as unknown as BlobsterDesign,
      'unknown field "extra"',
    ],
    ['a bad id', { ...design, id: 'Radar Watch' }, 'id must be lowercase'],
  ] as const)('refuses a design with %s', (_name, bad, message) => {
    expect(() => renderBlobsterSvg(bad)).toThrow(BlobsterDesignError)
    expect(() => renderBlobsterSvg(bad)).toThrow(message)
  })

  it('refuses text that is not JSON', () => {
    expect(() => renderBlobsterSvg('{not json')).toThrow(/the design is not JSON/)
  })

  it('refuses a layer with more than 128 elements', () => {
    expect(() => renderBlobsterSvg(withLayer('accessory', '<circle r="1"/>'.repeat(129)))).toThrow(
      'too complex',
    )
  })
})

describe('the creative skill folders', () => {
  it('ships every creative skill with a SKILL.md naming it', () => {
    const dir = creativeSkillsDir()
    for (const name of CREATIVE_SKILL_NAMES) {
      expect(readFileSync(join(dir, name, 'SKILL.md'), 'utf8')).toMatch(
        new RegExp(`^---\\nname: ${name}\\ndescription: `),
      )
    }
  })

  // Two node processes in a row: about 650ms alone, past 5s under a full parallel run.
  it('renders the same SVG bytes from the create-blobster script on two runs', () => {
    const root = mkdtempSync(join(tmpdir(), 'blobster-script-'))
    roots.push(root)
    const designFile = join(root, 'design.json')
    writeFileSync(designFile, JSON.stringify(design))
    const script = join(creativeSkillsDir(), 'create-blobster', 'scripts', 'render-blobster.mjs')
    const outputs = ['a.svg', 'b.svg'].map((name) => {
      const run = spawnSync(
        process.execPath,
        [script, designFile, '--out', join(root, name), '--json'],
        { encoding: 'utf8' },
      )
      expect(run.stderr).toBe('')
      expect(run.status).toBe(0)
      expect(JSON.parse(run.stdout)).toMatchObject({ id: 'radar-watch', format: 'svg' })
      return readFileSync(join(root, name))
    })
    expect(outputs[0]!.equals(outputs[1]!)).toBe(true)
    expect(outputs[0]!.toString('utf8')).toBe(renderBlobsterSvg(design).svg)
  }, 30_000)

  it('exits non-zero and names the field when the script is given an invalid design', () => {
    const root = mkdtempSync(join(tmpdir(), 'blobster-script-'))
    roots.push(root)
    const designFile = join(root, 'design.json')
    writeFileSync(designFile, JSON.stringify(withLayer('back', '<rect width="1" height="1"/>')))
    const script = join(creativeSkillsDir(), 'create-blobster', 'scripts', 'render-blobster.mjs')
    const run = spawnSync(process.execPath, [script, designFile, '--out', join(root, 'x.svg')], {
      encoding: 'utf8',
    })
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('layers.back must be empty')
  })
})
