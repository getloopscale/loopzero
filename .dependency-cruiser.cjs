/**
 * dependency-cruiser config — LoopZero architecture rules v3.
 *
 * Encodes the 12-module DAG of ADR-0001 v3 (accepted 2026-05-27).
 *
 * Run: pnpm check:deps
 * CI:  .github/workflows/architecture-guards.yml
 *
 * Invariants (NEVER NEGOTIATED):
 *   1. ZERO cycles (Acyclic Dependencies Principle — Robert Martin 1995, consensus)
 *   2. `core/` depends on NOTHING intra-monorepo (external npm packages allowed)
 *   3. Public API only flows through `<module>/index.ts` barrels.
 *      Exception: `core/contracts/<file>.ts` is the canonical home for shared
 *      client↔server types and may be imported directly by any module.
 *   4. Every declared edge MUST be enforced here (this file is the gate).
 *
 * Module map (11 modules; 18 directed module-pair edges):
 *   core           → (nothing intra-monorepo)
 *   config         → core
 *   cache          → core
 *   router         → core
 *   client         → core          (includes the react-query adapter)
 *   adapters       → core, router, services
 *   devtools       → core
 *   services       → (nothing intra-monorepo)
 *   server         → core, cache, config, devtools, services
 *   vite-plugin    → core, router, server, config, devtools, services
 *   cli            → core, vite-plugin, server, config, router, adapters, services
 */

/**
 * Helper: build a "<from> may only depend on these sinks" rule.
 * Forbidden = importing FROM `<from>` INTO any intra-src path NOT in `sinks`.
 */
function mayOnlyDependOn(name, fromPath, sinks) {
  // Build a regex that matches any intra-src path NOT in the allowed sinks.
  const allowed = [fromPath, ...sinks]
  // Allow imports into the module itself (intra-module) + any sink + node_modules (external).
  const allowedAlt = allowed.map((p) => p.replace(/^\^/, '').replace(/\/$/, '')).join('|')
  return {
    name,
    severity: 'error',
    comment:
      `ADR-0001 v3: ${name.replace('-may-only-depend-on-', ' may only depend on ').replace(/-/g, ', ')}. ` +
      'Update ADR-0001 v3 + this rule if the graph needs to change.',
    from: { path: fromPath },
    to: {
      path: '^packages/loopzero/src/',
      pathNot: `^(?:${allowedAlt})`,
    },
  }
}

module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Cycles violate Acyclic Dependencies Principle (Martin 1995, consensus). ' +
        'Break by extracting shared types into core/contracts/ (the canonical home).',
      from: {},
      to: { circular: true },
    },
    {
      name: 'core-depends-on-nothing',
      severity: 'error',
      comment:
        '`core/` is the foundation. Importing FROM core into any other intra-monorepo ' +
        'module is a layering violation. External npm packages are OK.',
      from: { path: '^packages/loopzero/src/core/' },
      to: {
        path: '^packages/loopzero/src/(?!core/)',
        pathNot: '^packages/loopzero/src/core/',
      },
    },

    // Per-module direction rules (one per module, 11 entries total — core/services
    // covered by their dedicated leaf rules above).
    mayOnlyDependOn('config-may-only-depend-on-core-services', '^packages/loopzero/src/config/', [
      'packages/loopzero/src/core/',
      'packages/loopzero/src/services/', // config/schema.ts composes services schema
    ]),
    mayOnlyDependOn('cache-may-only-depend-on-core', '^packages/loopzero/src/cache/', [
      'packages/loopzero/src/core/',
    ]),
    mayOnlyDependOn('router-may-only-depend-on-core', '^packages/loopzero/src/router/', [
      'packages/loopzero/src/core/',
    ]),
    mayOnlyDependOn('client-may-only-depend-on-core', '^packages/loopzero/src/client/', [
      'packages/loopzero/src/core/',
    ]),
    // `react-query` is no longer a module: it was absorbed into `client/` and now
    // lives as client/react-query.ts + client/react-query-adapter.ts. The rule that
    // named the old directory matched zero modules and reported green over an empty
    // set — the silent-empty-scope failure this file exists to prevent. It is not
    // restated for the new path because `client-may-only-depend-on-core` above
    // already covers everything under client/, and does so more strictly.
    mayOnlyDependOn(
      'adapters-may-only-depend-on-core-router-services',
      '^packages/loopzero/src/adapters/',
      [
        'packages/loopzero/src/core/',
        'packages/loopzero/src/router/',
        'packages/loopzero/src/services/',
        'packages/loopzero/src/config/', // adapters import LoopZeroConfig type
      ],
    ),
    mayOnlyDependOn('devtools-may-only-depend-on-core', '^packages/loopzero/src/devtools/', [
      'packages/loopzero/src/core/',
    ]),
    // services/ is intentionally Ca=N Ce=0 — declared as leaf in ADR-0001 v3.
    mayOnlyDependOn('services-depends-on-nothing-intra', '^packages/loopzero/src/services/', []),
    mayOnlyDependOn(
      'server-may-only-depend-on-core-cache-config-devtools-services',
      '^packages/loopzero/src/server/',
      [
        'packages/loopzero/src/core/',
        'packages/loopzero/src/cache/',
        'packages/loopzero/src/config/',
        'packages/loopzero/src/devtools/',
        'packages/loopzero/src/services/',
      ],
    ),
    mayOnlyDependOn(
      'vite-plugin-may-only-depend-on-core-router-server-config-devtools-services',
      '^packages/loopzero/src/vite-plugin/',
      [
        'packages/loopzero/src/core/',
        'packages/loopzero/src/router/',
        'packages/loopzero/src/server/',
        'packages/loopzero/src/config/',
        'packages/loopzero/src/devtools/',
        'packages/loopzero/src/services/',
      ],
    ),
    mayOnlyDependOn(
      'cli-may-only-depend-on-core-vite-plugin-server-config-router-adapters-services',
      '^packages/loopzero/src/cli/',
      [
        'packages/loopzero/src/core/',
        'packages/loopzero/src/vite-plugin/',
        'packages/loopzero/src/server/',
        'packages/loopzero/src/config/',
        'packages/loopzero/src/router/',
        'packages/loopzero/src/adapters/',
        'packages/loopzero/src/services/',
      ],
    ),

    {
      name: 'no-cross-module-internal-import',
      severity: 'error',
      comment:
        "A module's `_internal/` is PRIVATE to that module (architecture.md Invariant 3 — " +
        "privacy boundary). Importing another module's `_internal/` reaches past its public " +
        'surface. Intra-module imports of own `_internal/` are allowed. ' +
        "Move the symbol to the module's barrel (or `internal-api.ts`) if it is needed across modules.",
      from: { path: '^packages/loopzero/src/([^/]+)/' },
      to: {
        path: '^packages/loopzero/src/([^/]+)/_internal/',
        // `$1` references the FROM module capture group — allow same-module access only.
        pathNot: '^packages/loopzero/src/$1/',
      },
    },
    {
      name: 'no-orphans',
      severity: 'info',
      comment: 'Orphaned modules (no consumer) may be dead code.',
      from: {
        orphan: true,
        pathNot: [
          // Standard exceptions (dotfiles, configs, type-only, tests)
          '(^|/)(\\.[^/]+\\.(js|ts|json)$|tsconfig\\.json|index\\.ts|.*\\.d\\.ts$|.*\\.test\\.tsx?$|.*\\.test-d\\.tsx?$)',
          // Adapter entrypoints — consumed by deploy targets at build time, not by framework src
          '^packages/loopzero/src/adapters/(web|ws)-shim\\.ts$',
          '^packages/loopzero/src/server/body-parser-web\\.ts$',
        ],
      },
      to: {},
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: {
      path: ['\\.test\\.tsx?$', '\\.test-d\\.tsx?$', '/dist/', '/__tests__/'],
    },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    progress: { type: 'none' },
    reporterOptions: {
      text: { highlightFocused: true },
      dot: { theme: { graph: { rankdir: 'LR' } } },
    },
  },
}
