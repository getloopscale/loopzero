import { expect, it } from 'vitest'

import {
  branchToContinue,
  mayUseApi,
  mayUseGit,
  refsPushed,
  repositoryOf,
} from '../../../src/server/repository-job/github-access.js'

const target = { repository: 'pine/shop', branch: 'loopbot/fix-hours' }
const OLD = '0'.repeat(40)
const NEW = 'a'.repeat(40)

const line = (text: string) => (text.length + 4).toString(16).padStart(4, '0') + text
const push = (...refs: string[]) =>
  Buffer.from(
    refs
      .map((ref, at) =>
        line(`${OLD} ${NEW} ${ref}${at === 0 ? '\0 report-status agent=git/2' : ''}`),
      )
      .join('') + '0000PACK\0\0\0\x02',
  )
const none = Buffer.alloc(0)

it('knows a repository by its name or its address', () => {
  expect(repositoryOf('pine/shop')).toBe('pine/shop')
  expect(repositoryOf(' https://github.com/pine/shop.git ')).toBe('pine/shop')
  expect(repositoryOf('github.com/pine/shop.js/')).toBe('pine/shop.js')
  for (const wrong of [
    'shop',
    'pine/..',
    'pine/shop/tree/main',
    'https://evil.dev/pine/shop',
    '',
  ]) {
    expect(repositoryOf(wrong)).toBeUndefined()
  }
})

it('reads the refs of a push', () => {
  expect(refsPushed(push('refs/heads/one', 'refs/tags/v1'))).toEqual([
    'refs/heads/one',
    'refs/tags/v1',
  ])
  // Git asks with an empty push whether it may, before it sends a large one.
  expect(refsPushed(Buffer.from('0000'))).toEqual([])
  expect(refsPushed(push('refs/heads/one').subarray(0, 60))).toBeUndefined()
  expect(refsPushed(Buffer.from(line(`push-cert\0 x\n`) + '0000'))).toBeUndefined()
  expect(refsPushed(none)).toBeUndefined()
})

it('lets git push to the branch of the job, and nowhere else', () => {
  const may = mayUseGit(target)
  const path = '/pine/shop.git/git-receive-pack'
  expect(may({ method: 'POST', path, bodyStart: push('refs/heads/loopbot/fix-hours') })).toBe(true)
  for (const refs of [['refs/heads/main'], ['refs/heads/loopbot/fix-hours', 'refs/heads/main']]) {
    expect(may({ method: 'POST', path, bodyStart: push(...refs) })).toBe(false)
  }
  const bodyStart = push('refs/heads/loopbot/fix-hours')
  expect(may({ method: 'POST', path: '/pine/other.git/git-receive-pack', bodyStart })).toBe(false)
})

it('lets git read this repository only', () => {
  const may = mayUseGit(target)
  const refs = 'info/refs?service=git-upload-pack'
  expect(may({ method: 'GET', path: `/pine/shop.git/${refs}`, bodyStart: none })).toBe(true)
  expect(may({ method: 'GET', path: `/pine/private.git/${refs}`, bodyStart: none })).toBe(false)
  expect(
    may({ method: 'GET', path: `/pine/shop.git/../private.git/${refs}`, bodyStart: none }),
  ).toBe(false)
})

it('lets the job open a pull request from its branch, and read', () => {
  const may = mayUseApi(target)
  const pulls = '/repos/pine/shop/pulls'
  const from = (head: string) => Buffer.from(JSON.stringify({ head, base: 'main', title: 'Hours' }))
  expect(may({ method: 'POST', path: pulls, bodyStart: from('loopbot/fix-hours') })).toBe(true)
  expect(may({ method: 'POST', path: pulls, bodyStart: from('main') })).toBe(false)
  expect(may({ method: 'POST', path: pulls, bodyStart: Buffer.from('{') })).toBe(false)
  expect(may({ method: 'GET', path: `${pulls}/7/files`, bodyStart: none })).toBe(true)
  for (const [method, path] of [
    ['PUT', `${pulls}/7/merge`],
    ['DELETE', '/repos/pine/shop'],
    ['GET', '/repos/pine/shopping'],
    ['GET', '/repos/pine/shop/../private'],
    ['GET', '/repos/pine/shop/%2e%2e/private'],
    ['GET', '/user/repos'],
  ] as const) {
    expect(may({ method, path, bodyStart: none })).toBe(false)
  }
})

it('goes on only with an open pull request a job made in this repository', () => {
  const pull = {
    state: 'open',
    head: { ref: 'loopbot/1a2b3c4d', repo: { full_name: 'Pine/Shop' } },
  }
  expect(branchToContinue(pull, 'pine/shop', 'loopbot/')).toBe('loopbot/1a2b3c4d')
  for (const other of [
    { ...pull, state: 'closed' },
    { ...pull, head: { ...pull.head, ref: 'main' } },
    { ...pull, head: { ...pull.head, ref: 'loopbot/1a2b3c4d/../main' } },
    { ...pull, head: { ...pull.head, repo: { full_name: 'someone/shop' } } },
    { ...pull, head: { ...pull.head, repo: null } },
    { message: 'Not Found' },
  ]) {
    expect(branchToContinue(other, 'pine/shop', 'loopbot/')).toBeUndefined()
  }
})
