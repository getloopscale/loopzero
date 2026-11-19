/**
 * Regression guard — the default template's EXTERNAL dep pins (`@getloopscale/loopzero-sdk`, `@getloopscale/ui`) must stay
 * compatible with what the pinned `loopzero` / `@getloopscale/loopzero-ui` require.
 * only tracks WORKSPACE packages (loopzero / @getloopscale/loopzero-agents / create-loopzero), so these npm-external pins
 * have NO auto-sync and silently drifted:
 *  - `@getloopscale/loopzero-sdk` was left at a stale `^2.25.0` while `loopzero@0.43.0` peers `@getloopscale/loopzero-sdk ^4.0.1` — every
 *    scaffolded surface (web/tui/desktop) then installed an incompatible SDK 2.x.
 *  - `@getloopscale/ui` was `^0.14.0` while `@getloopscale/loopzero-ui@1.x` peers `@getloopscale/ui >=0.22.0` — a peer conflict.
 * This test is their guard: a future `loopzero` major that moves the SDK line must bump this pin too.
 */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const TEMPLATE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../templates/default/package.json.tmpl',
)
const parsed = JSON.parse(readFileSync(TEMPLATE, 'utf8')) as {
  dependencies: Record<string, string>
}
const deps = parsed.dependencies

describe('default template external dep pins (regression guard)', () => {
  it('test_sdk_pin_on_v5_line (the line that carries the .claude parity surfaces)', () => {
    // Caret prefix on the v5 line — a stale `^2.25.0` / `^3.x` / `^4.x` would install an SDK the
    // framework rejects.
    //
    // Was the v4 line until B-029. Not a threshold somebody chose to raise: `CompatSurface`, the
    // `.claude/rules` discovery spec, `settings.local.json` and `CLAUDE_PROJECT_DIR` are all absent
    // from 4.x and present from 5.0.0, measured by unpacking the tarballs. A scaffold pinning 4.x
    // handed every new project an SDK with none of the parity this framework advertises, and
    // nothing said so — which is the worst instance of that defect, because it reaches everyone who
    // starts a project rather than only those who read a range.
    expect(deps['@getloopscale/loopzero-sdk']).toMatch(/^\^5\./)
  })

  it('pins an SDK floor no lower than the one the loopzero peer range asks for', () => {
    // The scaffold installs `loopzero`, which peers `@getloopscale/loopzero-sdk`. A template floor below loopzero's
    // peer floor admits an SDK loopzero refuses, and the app meets it as a peer warning or a second
    // SDK copy. B-412 raised loopzero's peer to the caching release, so this pin follows it.
    const loopzero = JSON.parse(
      readFileSync(
        join(dirname(fileURLToPath(import.meta.url)), '../../../loopzero/package.json'),
        'utf8',
      ),
    ) as { peerDependencies: Record<string, string> }
    const floor = (range: string): number => {
      const m = /(\d+)\.(\d+)\.(\d+)/.exec(range)
      if (m === null) throw new Error(`cannot read a floor out of "${range}"`)
      return Number(m[1]) * 1_000_000 + Number(m[2]) * 1000 + Number(m[3])
    }
    const peer = loopzero.peerDependencies['@getloopscale/loopzero-sdk'] ?? ''
    const pin = deps['@getloopscale/loopzero-sdk'] ?? ''
    expect(
      floor(pin),
      `the template pins @getloopscale/loopzero-sdk "${pin}" below loopzero's peer range "${peer}"`,
    ).toBeGreaterThanOrEqual(floor(peer))
  })

  it('test_getloopscale_ui_satisfies_loopzero_ui_peer (>=0.22.0)', () => {
    // @getloopscale/loopzero-ui@1.x peers @getloopscale/ui `>=0.22.0 <1`; a stale `^0.14.0` breaks the peer.
    const pin = deps['@getloopscale/ui'] ?? ''
    const match = /^\^0\.(\d+)\./.exec(pin)
    expect(match, `@getloopscale/ui pin '${pin}' must be a ^0.22+ caret`).not.toBeNull()
    const minor = match === null ? 0 : Number(match[1])
    expect(minor).toBeGreaterThanOrEqual(22)
  })
})

describe('default template carries the toolchain loopzero no longer installs', () => {
  it('lists vite, @vitejs/plugin-react, typescript and tsx in devDependencies', () => {
    const dev = (
      JSON.parse(readFileSync(TEMPLATE, 'utf8')) as { devDependencies: Record<string, string> }
    ).devDependencies
    for (const name of ['vite', '@vitejs/plugin-react', 'typescript', 'tsx']) {
      expect(dev[name], name).toBeDefined()
    }
  })
})
