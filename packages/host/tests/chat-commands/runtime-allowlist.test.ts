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

  it('keeps an entry of one account apart from the other accounts of the platform', async () => {
    const allowlist = openRuntimeAllowlist(fileIn())

    await allowlist.add('telegram:42', 'dm', 'alerts')

    expect(allowlist.list('dm', 'alerts')).toEqual(['telegram:42'])
    expect(allowlist.list('dm')).toEqual([])
    expect(allowlist.admitted('dm', 'alerts')).toEqual(['telegram:42'])
    expect(allowlist.admitted('dm', 'default')).toEqual([])
    expect(allowlist.accounts()).toEqual(['alerts'])
  })

  it("admits an entry of every account on each account, before the account's own", async () => {
    const allowlist = openRuntimeAllowlist(fileIn())

    await allowlist.add('telegram:1', 'dm')
    await allowlist.add('telegram:2', 'dm', 'alerts')

    expect(allowlist.admitted('dm', 'alerts')).toEqual(['telegram:1', 'telegram:2'])
    expect(allowlist.admitted('dm', 'default')).toEqual(['telegram:1'])
  })

  it('writes version 3 once an entry names an account, and reads it back', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)

    await allowlist.add('telegram:1', 'group')
    await allowlist.add('telegram:2', 'dm', 'alerts')

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 3,
      dm: [],
      group: ['telegram:1'],
      accounts: { alerts: { dm: ['telegram:2'], group: [] } },
    })
    const reopened = openRuntimeAllowlist(file)
    expect(reopened.list('dm', 'alerts')).toEqual(['telegram:2'])
    expect(reopened.list('group')).toEqual(['telegram:1'])
  })

  it('writes version 2 again once no account holds an entry, so an older reader opens the file', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)

    await allowlist.add('telegram:2', 'dm', 'alerts')
    await allowlist.remove('telegram:2', 'dm', 'alerts')

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 2, dm: [], group: [] })
  })

  it('reads a version 2 file with its entries on every account, as they were admitted, and keeps them on the next account change', async () => {
    const file = fileIn()
    writeFileSync(file, JSON.stringify({ version: 2, dm: ['telegram:7'], group: [] }))
    const allowlist = openRuntimeAllowlist(file)

    expect(allowlist.admitted('dm', 'alerts')).toEqual(['telegram:7'])
    expect(allowlist.admitted('dm', 'default')).toEqual(['telegram:7'])
    await allowlist.add('telegram:8', 'dm', 'alerts')

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      version: 3,
      dm: ['telegram:7'],
      group: [],
      accounts: { alerts: { dm: ['telegram:8'], group: [] } },
    })
  })

  it('refuses an account that is no account id, and changes nothing', async () => {
    const file = fileIn()
    const allowlist = openRuntimeAllowlist(file)

    await expect(allowlist.add('telegram:1', 'dm', 'Bad Account')).rejects.toMatchObject({
      code: 'invalid_account',
    })
    expect(allowlist.revision).toBe(0)
  })

  it.each([
    ['not JSON', 'nope', 'malformed'],
    ['another shape', '{"senders":"telegram:1"}', 'malformed'],
    ['a key that is not a string', '{"version":1,"senders":[1]}', 'malformed'],
    ['a version 2 file without its group list', '{"version":2,"dm":[]}', 'malformed'],
    [
      'a version 3 file with an account that is no account id',
      '{"version":3,"dm":[],"group":[],"accounts":{"Bad Id":{"dm":[],"group":[]}}}',
      'malformed',
    ],
    ['a version 3 file without its accounts', '{"version":3,"dm":[],"group":[]}', 'malformed'],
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
