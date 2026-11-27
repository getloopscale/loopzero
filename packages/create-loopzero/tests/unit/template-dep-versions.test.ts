/**
 * Regression guard — the default template's EXTERNAL dep pins (`loopzero-sdk`, `@getloopscale/ui`) must stay
 * compatible with what the pinned `loopzero` / `loopzero-ui` require.
 * only tracks WORKSPACE packages (loopzero / loopzero-agents / create-loopzero), so these npm-external pins
 * have NO auto-sync and silently drifted:
 *  - `loopzero-sdk` was left at a stale `^2.25.0` while `loopzero@0.43.0` peers `loopzero-sdk ^4.0.1` — every
 *    scaffolded surface (web/tui/desktop) then installed an incompatible SDK 2.x.
 *  - `@getloopscale/ui` was `^0.14.0` while `loopzero-ui@1.x` peers `@getloopscale/ui >=0.22.0` — a peer conflict.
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
  it('test_sdk_pin_on_the_current_line (the line that carries the .claude parity surfaces)', () => {
    // Caret prefix on the v5 line — a stale `^2.25.0` / `^3.x` / `^4.x` would install an SDK the
    // framework rejects.
    //
    // Was the v4 line until B-029. Not a threshold somebody chose to raise: `CompatSurface`, the
    // `.claude/rules` discovery spec, `settings.local.json` and `CLAUDE_PROJECT_DIR` are all absent
    // from 4.x and present from 5.0.0, measured by unpacking the tarballs. A scaffold pinning 4.x
    // handed every new project an SDK with none of the parity this framework advertises, and
    // nothing said so — which is the worst instance of that defect, because it reaches everyone who
    // starts a project rather than only those who read a range.
    //
    // The version line restarted at 0.1.0 with all of that in it, so the pin is a caret on 0.x.
    expect(deps['loopzero-sdk']).toMatch(/^\^0\.[1-9]/)
  })

  it('pins an SDK floor no lower than the one the loopzero peer range asks for', () => {
    // The scaffold installs `loopzero`, which peers `loopzero-sdk`. A template floor below loopzero's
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
    const peer = loopzero.peerDependencies['loopzero-sdk'] ?? ''
    const pin = deps['loopzero-sdk'] ?? ''
    expect(
      floor(pin),
      `the template pins loopzero-sdk "${pin}" below loopzero's peer range "${peer}"`,
    ).toBeGreaterThanOrEqual(floor(peer))
  })

  it('pins a @getloopscale/ui range that the installed loopzero-ui peer range accepts', () => {
    // The floor is read from the loopzero-ui this repository installs. It was a number written in
    // this file, and it stayed at 22 while the peer moved to `>=0.37.1 <1`: a new project then
    // failed `npm install` with ERESOLVE, because no version satisfies `^0.26.0` and the peer.
    const here = dirname(fileURLToPath(import.meta.url))
    const ui = JSON.parse(
      readFileSync(join(here, '../../../loopzero/node_modules/loopzero-ui/package.json'), 'utf8'),
    ) as { peerDependencies: Record<string, string> }
    const peer = ui.peerDependencies['@getloopscale/ui'] ?? ''
    const peerFloor = /^>=0\.(\d+)\.\d+ <1$/.exec(peer)
    if (peerFloor === null) throw new Error(`unexpected loopzero-ui peer range "${peer}"`)

    const pin = deps['@getloopscale/ui'] ?? ''
    const caret = /^\^0\.(\d+)\.\d+$/.exec(pin)
    expect(caret, `@getloopscale/ui pin "${pin}" must be a caret on 0.x`).not.toBeNull()
    // `^0.A.B` admits only 0.A.x, so it meets `>=0.X.Y <1` when A is at least X.
    expect(
      Number(caret?.[1]),
      `the template pins @getloopscale/ui "${pin}", which loopzero-ui's peer range "${peer}" refuses`,
    ).toBeGreaterThanOrEqual(Number(peerFloor[1]))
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
