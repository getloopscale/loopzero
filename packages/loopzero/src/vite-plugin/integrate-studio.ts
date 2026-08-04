import type { Plugin } from 'vite'

/**
 * loopzero#133 — mount LoopZero Studio at `/_studio` on the dev server.
 *
 * `@getloopscale/loopzero-studio` ships a Vite plugin that serves the reflection API (`/_studio/api/*` — agents,
 * tools, skills, workflows, health) and the SPA. It was proven end-to-end on the Studio side and
 * simply never registered here, so `/_studio` answered 404 in a real `loopzero dev` and the M1 DoD
 * ("reflection endpoint ON loopzero's dev server") stayed open.
 *
 * ## Optional and detected, not a hard dependency
 *
 * The issue proposed `dependencies += "@getloopscale/loopzero-studio"`. This mounts it the way the repo already
 * mounts `@getloopscale/loopzero-ui` instead — optional peer, dynamic import, absence is a no-op (ADR-0018 /
 * ADR-0020 established that shape). A hard dependency would make every deployed app download a
 * development UI it never runs, to serve a route that only exists in dev.
 *
 * The cost of the softer wiring is that `/_studio` silently does not exist when the package is not
 * installed. That is deliberate and symmetric with `@getloopscale/loopzero-ui`: an app that did not ask for Studio
 * should not be told about it on every boot.
 *
 * ## Dev only
 *
 * `apply: 'serve'` is enforced HERE rather than trusted from the plugin: mounting a development UI
 * on a production build is a security surface, not a papercut, and this is the layer that knows
 * which mode it is in.
 */
export interface StudioModule {
  loopzeroStudio?: () => Plugin
}

/**
 * The real import, injectable so tests can exercise all three branches.
 *
 * A seam rather than a module mock, because `@getloopscale/loopzero-studio` is an OPTIONAL peer and is therefore
 * NOT installed in this repo — and vitest cannot mock a specifier it cannot resolve. Testing the
 * "package present" and "package malformed" branches has no other route. Mirrors `loadSwc` in
 * `@getloopscale/loopzero-http`'s swc loader, which is injectable for the same reason.
 */
export type StudioImporter = () => Promise<StudioModule>

export async function integrateStudio(
  // The specifier is resolved at RUNTIME, not by `tsc`: `@getloopscale/loopzero-studio` is an optional peer, so
  // it is absent from this repo and a static import would fail the typecheck for every consumer who
  // never installs it. The `catch` above is the real contract — absence is a supported state.
  importStudio: StudioImporter = () =>
    import(/* @vite-ignore */ '@getloopscale/loopzero-studio' + '/plugin') as Promise<StudioModule>,
): Promise<Plugin[]> {
  let mod: StudioModule | undefined
  try {
    mod = await importStudio()
  } catch {
    // Not installed — the normal case for an app that never asked for Studio. Silent by design:
    // a boot-time notice about an optional dev tool is noise on every single `loopzero dev`.
    return []
  }

  if (typeof mod.loopzeroStudio !== 'function') {
    // Installed but NOT shaped as expected — a version skew, and the one case that must be loud.
    // Silence here would present "Studio is broken" as "Studio is not installed", which sends the
    // user looking in the wrong place entirely (error-handling.md § 2).
    console.warn(
      '[loopzero] @getloopscale/loopzero-studio is installed but does not export `loopzeroStudio()` from ' +
        '`@getloopscale/loopzero-studio/plugin`. /_studio will not be served. Check the installed version.',
    )
    return []
  }

  const plugin = mod.loopzeroStudio()
  // The Studio plugin guards itself (`next()` for anything outside `/_studio`), so ordering against
  // the other middlewares does not matter.
  return [{ ...plugin, apply: 'serve' }]
}
