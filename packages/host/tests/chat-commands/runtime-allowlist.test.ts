import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { openRuntimeAllowlist, RuntimeAllowlistError } from '../../src/chat-commands/index.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) {
    chmodSync(root, 0o700)
    rmSync(root, { recursive: true, force: true })
  }
})

function fileIn(): string {
  const root = mkdtempSync(join(tmpdir(), 'host-allowlist-'))
  roots.push(root)
  return join(root, 'allowlist.json')
}

describe('openRuntimeAllowlist', () => {
  it('starts empty where no file exists, and keeps what was added across a reopen', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)
    expect(allowlist.list('dm')).toEqual([])

    expect(await allowlist.add('telegram:42', 'dm')).toBe(true)
    expect(await allowlist.add('slack:U1', 'dm')).toBe(true)

    expect(openRuntimeAllowlist(file).list('dm')).toEqual(['telegram:42', 'slack:U1'])
    expect(statSync(file).mode & 0o077).toBe(0)
  })

  it('says whether an add or a remove changed anything, and counts the changes', async () => {
    const allowlist = openRuntimeAllowlist(fileIn())

    expect(await allowlist.add('telegram:42', 'dm')).toBe(true)
    expect(await allowlist.add('telegram:42', 'dm')).toBe(false)
    expect(allowlist.has('telegram:42', 'dm')).toBe(true)
    expect(await allowlist.remove('telegram:7', 'dm')).toBe(false)
    expect(await allowlist.remove('telegram:42', 'dm')).toBe(true)

    expect(allowlist.has('telegram:42', 'dm')).toBe(false)
    expect(allowlist.revision).toBe(2)
  })

  it('keeps concurrent changes in the order they were asked for', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)

    await Promise.all([
      allowlist.add('a:1', 'dm'),
      allowlist.add('b:2', 'group'),
      allowlist.remove('a:1', 'dm'),
      allowlist.add('c:3', 'dm'),
    ])

    expect(allowlist.list('dm')).toEqual(['c:3'])
    expect(allowlist.list('group')).toEqual(['b:2'])
    expect(openRuntimeAllowlist(file).list('dm')).toEqual(['c:3'])
    expect(openRuntimeAllowlist(file).list('group')).toEqual(['b:2'])
  })

  it('changes nothing when the save fails', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)
    await allowlist.add('a:1', 'dm')
    chmodSync(join(file, '..'), 0o500)

    await expect(allowlist.add('b:2', 'group')).rejects.toThrow()

    expect(allowlist.list('dm')).toEqual(['a:1'])
    expect(allowlist.list('group')).toEqual([])
    expect(allowlist.revision).toBe(1)
  })

  it('keeps a direct-message entry and a group entry apart, so one never admits the other', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)

    await allowlist.add('telegram:42', 'group')

    expect(allowlist.has('telegram:42', 'group')).toBe(true)
    expect(allowlist.has('telegram:42', 'dm')).toBe(false)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 2,
      dm: [],
      group: ['telegram:42'],
    })
  })

  it('reads a version 1 file with its senders in both scopes, as they were admitted, and writes version 2 on the next change', async () => {
    const file = fileIn()
    writeFileSync(file, JSON.stringify({ version: 1, senders: ['telegram:7'] }))
    const allowlist = openRuntimeAllowlist(file)

    expect(allowlist.list('dm')).toEqual(['telegram:7'])
    expect(allowlist.list('group')).toEqual(['telegram:7'])
    await allowlist.remove('telegram:7', 'group')

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 2,
      dm: ['telegram:7'],
      group: [],
    })
  })

  it.each([
    ['not JSON', 'nope', 'malformed'],
    ['another shape', '{"senders":"telegram:1"}', 'malformed'],
    ['a key that is not a string', '{"version":1,"senders":[1]}', 'malformed'],
    ['a version 2 file without its group list', '{"version":2,"dm":[]}', 'malformed'],
  ])('refuses a file that is %s and leaves it as it is', (_case, body, code) => {
    const file = fileIn()
    writeFileSync(file, body)

    const refusal = (() => {
      try {
        return openRuntimeAllowlist(file)
      } catch (error) {
        return error
      }
    })()

    expect(refusal).toBeInstanceOf(RuntimeAllowlistError)
    expect(refusal).toMatchObject({ code })
    expect(readFileSync(file, 'utf8')).toBe(body)
  })
})
