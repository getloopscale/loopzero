import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { webchatAssets } from '../src/webchat/page.js'

let dir: string | undefined

afterEach(() => {
  if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

/** The page's lazy chunks are served by name from a list fixed at start, never from request text. */
describe('the WebChat asset list', () => {
  it('lists the two entry files and the chunks the build wrote, and nothing else in the directory', () => {
    dir = mkdtempSync(join(tmpdir(), 'webchat-assets-'))
    for (const name of [
      'app.js',
      'app.css',
      'chunk-AB12CD34.js',
      'notes.txt',
      'chunk-evil.js.map',
      'secrets.env',
    ]) {
      writeFileSync(join(dir, name), '')
    }

    expect(webchatAssets(dir)).toEqual({
      'app.js': 'text/javascript; charset=utf-8',
      'app.css': 'text/css; charset=utf-8',
      'chunk-AB12CD34.js': 'text/javascript; charset=utf-8',
    })
  })

  it('lists the fonts the build wrote, as fonts', () => {
    dir = mkdtempSync(join(tmpdir(), 'webchat-assets-'))
    for (const name of ['app.js', 'font-XY98ZW76.woff2', 'font-evil.woff2.txt', 'other.woff2']) {
      writeFileSync(join(dir, name), '')
    }

    expect(webchatAssets(dir)['font-XY98ZW76.woff2']).toBe('font/woff2')
    expect(Object.keys(webchatAssets(dir))).toEqual(['app.js', 'app.css', 'font-XY98ZW76.woff2'])
  })

  it('is the two entry files when the bundle has not been built', () => {
    expect(Object.keys(webchatAssets('/no/such/directory'))).toEqual(['app.js', 'app.css'])
  })
})
