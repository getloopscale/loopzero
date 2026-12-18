import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { holdsSocket } from '../../packages/loopzero/src/testing/start-test-server.js'

/**
 * A dev server opens and closes files while startTestServer reads its fds from /proc. An fd that
 * closes between the directory read and the readlink must not hide the listening socket the same
 * process holds on another fd, or the server's own listener reads as a foreign one.
 */
describe.runIf(process.platform === 'linux')('holdsSocket', () => {
  const stat = () => readFileSync('/proc/self/stat', 'utf8')
  const ownGroup = () =>
    Number(
      stat()
        .slice(stat().lastIndexOf(')') + 2)
        .split(' ')[2],
    )
  const links: Record<string, string> = { '3': '/tmp/some-file', '5': 'socket:[4242]' }
  const readLink = (path: string): string => {
    const link = links[path.slice(path.lastIndexOf('/') + 1)]
    if (link === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return link
  }

  it('finds the socket when another fd closes during the scan', () => {
    const held = holdsSocket('self', ownGroup(), new Set(['4242']), {
      listFds: () => ['3', '4', '5'],
      readLink,
    })

    expect(held).toBe(true)
  })

  it('does not find a socket the process does not hold', () => {
    const held = holdsSocket('self', ownGroup(), new Set(['9999']), {
      listFds: () => ['3', '4', '5'],
      readLink,
    })

    expect(held).toBe(false)
  })
})
