/**
 * B-046 — a string the user reads does not cite something that does not exist.
 *
 * Ten command descriptions carried milestone IDs — `(M21)`, `(M39)`, `(M50)` — and this repository
 * has no ROADMAP.md at all, so none of them resolve. A rendered configuration error pointed the
 * user at `docs/CONFIGURATION.md`, and there is no `docs/` directory.
 *
 * These are not comments. They are what the product SAYS, at the moment the user is already looking
 * for help, and each one sends them somewhere that is not there. Internal provenance in a `//`
 * comment is a different thing and is left alone.
 */
import { describe, expect, it } from 'vitest'

/**
 * B-078 — `/delete` is routed and never defaults to the current session.
 *
 * A command that parses and reaches no handler is the B-028 defect in another costume, so the route
 * is asserted rather than assumed. The bare form is asserted too: archiving defaults to the current
 * session because it is reversible, and deletion must not inherit that gesture.
 */
describe('/delete routing', () => {
  it('test_delete_routes_with_its_argument', async () => {
    const { routeCommand } = await import('../../src/commands/registry.js')
    expect(routeCommand('/delete tui-abc')).toEqual({ kind: 'delete', arg: 'tui-abc' })
  })

  it('test_bare_delete_carries_no_target', async () => {
    // Routed, but with an empty arg the handler refuses — the guard lives there, and this pins that
    // the router does NOT helpfully substitute the current session on the way.
    const { routeCommand } = await import('../../src/commands/registry.js')
    expect(routeCommand('/delete')).toEqual({ kind: 'delete', arg: '' })
  })

  it('test_delete_is_advertised_in_the_command_list', async () => {
    const { BUILTIN_COMMAND_NAMES } = await import('../../src/commands/registry.js')
    expect(BUILTIN_COMMAND_NAMES.has('delete')).toBe(true)
  })
})

/**
 * B-075 — `/copy` and `/export` are routed and advertised.
 *
 * A command that parses and reaches no handler is the B-028 defect in another costume, so the route
 * is asserted rather than assumed.
 */
describe('transcript command routing', () => {
  it('test_copy_and_export_route', async () => {
    const { routeCommand } = await import('../../src/commands/registry.js')
    expect(routeCommand('/copy')).toEqual({ kind: 'copy' })
    expect(routeCommand('/export notes.md')).toEqual({ kind: 'export', arg: 'notes.md' })
    expect(routeCommand('/export')).toEqual({ kind: 'export', arg: '' })
  })

  it('test_both_are_advertised_in_the_command_list', async () => {
    const { BUILTIN_COMMAND_NAMES } = await import('../../src/commands/registry.js')
    expect(BUILTIN_COMMAND_NAMES.has('copy')).toBe(true)
    expect(BUILTIN_COMMAND_NAMES.has('export')).toBe(true)
  })
})
