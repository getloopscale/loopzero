import { cpus, freemem, totalmem } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineConfig, type TestProjectInlineConfiguration } from 'vitest/config'

const MAX_WORKERS = Math.max(2, cpus().length - 4)

const REPO_ROOT = path.dirname(fileURLToPath(import.meta.url))
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A path under an OS temp directory that is not inside this repository (see `server.deps`). */
// eslint-disable-next-line security/detect-non-literal-regexp -- built from this file's own path, escaped
const TEMP_PATH_OUTSIDE_REPO = new RegExp(
  `^(?!${escapeRegExp(REPO_ROOT)}/)(?:/tmp/|/var/folders/|/private/var/folders/)`,
)

/**
 * What the run actually got, printed once, in CI only (getloopscale/loopzero#635).
 *
 * The coverage leg dies at its own 30-minute limit with no failing test in the log, always at the
 * same point, and it does not reproduce on a developer machine. The two hypotheses on that issue —
 * memory pressure, and contention in the final phase — are separated by numbers nobody was
 * printing, so every author who met the red mark bisected their own commit instead.
 *
 * `maxWorkers` is the one worth seeing. `Math.max(2, cpus().length - 4)` was tuned where it leaves
 * eight workers; on the `ubuntu-24.04` runner, which has FOUR vCPUs, `4 - 4 = 0` and the floor
 * takes over — so CI runs with 2 workers and each one carries four times the files. `NODE_OPTIONS:
 * --max-old-space-size=8192` in `ci.yml` is per PROCESS, so the ceiling those two workers may claim
 * is 16 GB, on a runner that has 16 GB in total.
 *
 * A measurement, not a fix. Nothing here changes behaviour: it makes the next hung run say what it
 * was given, so the difference between "the environment changed" and "the environment was always
 * this tight and the volume grew into it" is read off the log rather than argued.
 *
 * CI only, because on a developer machine it is a line of noise on every run — and the defect it
 * serves has never been seen off CI.
 */
// Guarded by an env var rather than a module-level boolean: this config is EVALUATED ONCE PER
// PROJECT, in the same process, so a plain flag printed the line three times. The variable is
// inherited by the workers too, so it does not come back there either.
if (
  (process.env.CI === 'true' || process.env.GITHUB_ACTIONS !== undefined) &&
  process.env.LOOPZERO_635_ENV_REPORTED === undefined
) {
  process.env.LOOPZERO_635_ENV_REPORTED = '1'
  const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1)
  console.error(
    `[vitest] cpus=${cpus().length} maxWorkers=${MAX_WORKERS} ` +
      `mem=${gb(totalmem())}GB total / ${gb(freemem())}GB free ` +
      `NODE_OPTIONS=${process.env.NODE_OPTIONS ?? '(unset)'} (loopzero#635)`,
  )
}

/**
 * LoopClaw refuses to load outside `^22.19.0 || >=24.11.0` (`apps/loopclaw/package.json` engines,
 * set by its narrowest dependency, getloopscale/loopzero#36), so on an older Node its
 * project would only fail at import, and it is left out there.
 */
export function nodeSupportsLoopClaw(version = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return (major === 22 && minor >= 19) || (major === 24 && minor >= 11) || major >= 25
}

/**
 * Whether this run was started with `--typecheck.only`.
 *
 * Vitest 4 hands a short list of CLI options down to each project, and `typecheck` is not on it, so
 * `vitest --typecheck.only --run` over the `projects` list below executed the whole suite: 18391
 * tests in the `Type tests` job of CI run 48888892561, the same work as the unit job.
 */
export function isTypecheckOnlyRun(argv: readonly string[] = process.argv): boolean {
  return argv.some((arg) => arg === '--typecheck.only' || arg === '--typecheck.only=true')
}

/**
 * Whether this run was started with `--typecheck.enabled=false`. The unit shards in CI pass it: the
 * `Type tests` job checks the same `.test-d.ts` files once, so each shard checking its share again
 * repeated that work (up to 55 s of a shard in CI run 48925073376).
 */
export function isTypecheckOffRun(argv: readonly string[] = process.argv): boolean {
  return argv.includes('--typecheck.enabled=false')
}

/** Whether this run is one slice of the suite (`vitest --shard=<index>/<count>`). */
export function isShardRun(argv: readonly string[] = process.argv): boolean {
  return argv.some((arg) => arg === '--shard' || arg.startsWith('--shard='))
}

/** A project as this file lists one: a config file's path, or an inline config. */
type Project = string | TestProjectInlineConfiguration

/**
 * The projects as given, or, on a `--typecheck.only` run, each told so itself. A project file is
 * extended rather than listed, so it keeps its own `typecheck.include` and `tsconfig`; an inline
 * project with its typechecker turned off owns no type test and is left out.
 */
export function typecheckOnlyWhenAsked(typecheckOnly: boolean, projects: Project[]): Project[] {
  if (!typecheckOnly) return projects
  const typesOnly = { enabled: true, only: true }
  return projects.flatMap((project): Project[] => {
    if (typeof project === 'string') {
      const root = path.dirname(project)
      return [{ extends: project, root, test: { name: path.basename(root), typecheck: typesOnly } }]
    }
    const typecheck = project.test?.typecheck
    if (typecheck?.enabled === false) return []
    return [{ ...project, test: { ...project.test, typecheck: { ...typecheck, ...typesOnly } } }]
  })
}

/**
 * The projects as given, or, on a `--typecheck.enabled=false` run, each with its typechecker off.
 * Vitest 4 does not hand that flag down to the projects either. A project file is extended, so it
 * keeps its own name and every other setting.
 */
export function typecheckOffWhenAsked(typecheckOff: boolean, projects: Project[]): Project[] {
  if (!typecheckOff) return projects
  return projects.map((project): TestProjectInlineConfiguration => {
    if (typeof project === 'string') {
      return {
        extends: project,
        root: path.dirname(project),
        test: { typecheck: { enabled: false } },
      }
    }
    const typecheck = project.test?.typecheck
    return { ...project, test: { ...project.test, typecheck: { ...typecheck, enabled: false } } }
  })
}

export default defineConfig({
  test: {
    globals: true,
    // The run EXECUTES the packages' suites, not just the root one.
    //
    // Coverage counts `packages/*/src/**` (see `coverage.include` below) while the root `include`
    // only runs `tests/**`. That left 216 test files — agents 133, http 55, create-loopzero 11,
    // presenter 10, loopzero 7 — out of the numerator, with the sources they cover in the denominator,
    // which is why `agents/src/auth` reported 0% despite having four passing suites.
    //
    // Each project brings its own config (aliases, environment, setup); listing them here
    // aggregates them into a single run and coverage adds up. The upgrade to vitest 4 unblocked
    // this: until then the packages ran 3.2.6 and the 4.x provider broke on them.
    projects: typecheckOffWhenAsked(
      isTypecheckOffRun(),
      typecheckOnlyWhenAsked(isTypecheckOnlyRun(), [
        {
          extends: true,
          test: {
            name: 'root',
            // Everything under `tests/` EXCEPT integration and smoke, which the sibling project below
            // serializes. Stated as an exclusion rather than a list of directories on purpose: a list
            // fails by omission — add a directory and it silently never runs. The floor that proves
            // this reaches every file is `tests/unit/vitest-projects-cover-every-test.test.ts`, which
            // caught exactly that gap (plus a double-claim) on this split's first attempt.
            include: ['tests/**/*.test.ts', 'tests/**/*.test-d.ts'],
            exclude: [
              '**/node_modules/**',
              'tests/integration/**',
              'tests/smoke/**',
              'tests/fixtures/**',
            ],
            fileParallelism: true,
          },
        },
        {
          extends: true,
          test: {
            name: 'root-serial',
            // The files that genuinely contend: they bind ports (`loopzero dev`), run the real build,
            // or drive a scaffolded app end to end. Serialized among THEMSELVES — which is the
            // guarantee the original setting was written for.
            // `tests/integration/typecheck-clean-gate.test.ts` is one of them: it runs
            // `pnpm typecheck`, which is `pnpm build:packages && tsc --noEmit`, and every package's
            // tsup config cleans its dist before writing it. Serialized here, no other file of this
            // group reads dist while it rebuilds (B-700). This removes contention within the group
            // only: files of the parallel `root` project and the package projects run beside it and
            // can still read a dist it is rebuilding.
            include: ['tests/integration/**/*.test.ts', 'tests/smoke/**/*.test.ts'],
            // The type-test suite belongs to `root` alone. Without this, both projects inherit the
            // top-level `typecheck.include` and 22 `.test-d.ts` files are checked TWICE — measured,
            // and the reason the first attempt at this split reported more green tests than exist.
            typecheck: { enabled: false },
            fileParallelism: false,
          },
        },
        // Every package that owns tests is listed. A package whose config exists but
        // is missing here runs nowhere and reports nothing — which is how 18 files
        // in `loopzero`, `create-loopzero` and `tauri` typechecked without ever executing
        // (getloopscale/loopzero#357). `tests/unit/vitest-projects-cover-every-test.test.ts`
        // is what keeps this list honest; it sweeps `packages/*/tests` too.
        './packages/agents/vitest.config.ts',
        './packages/agents-pty/vitest.config.ts',
        './packages/agent-store/vitest.config.ts',
        './packages/board/vitest.config.ts',
        './packages/connect/vitest.config.ts',
        './packages/express/vitest.config.ts',
        './packages/fastify/vitest.config.ts',
        './packages/host/vitest.config.ts',
        './packages/http/vitest.config.ts',
        './packages/next/vitest.config.ts',
        './packages/presenter/vitest.config.ts',
        './packages/remote/vitest.config.ts',
        './packages/team/vitest.config.ts',
        './packages/loopzero/vitest.config.ts',
        './packages/create-loopzero/vitest.config.ts',
        './packages/tauri/vitest.config.ts',
        ...(nodeSupportsLoopClaw() ? ['./apps/loopclaw/vitest.config.ts'] : []),
      ]),
    ),
    // A better-sqlite3 NODE_MODULE_VERSION mismatch surfaces as a raw test failure. Run
    // `pnpm rebuild better-sqlite3` when it does.
    // loopzero-test-suite-cleanup followup 2026-06-05 — register `tsx/esm`
    // ESM loader inside every test worker so `loadConfig()` (and downstream
    // tests that spawn `loopzero dev`/`build`) can `await import(...loopzero.config.ts)`
    // against user-authored TypeScript configs. CLI bin already calls
    // `import "tsx/esm"` at startup; setupFiles closes the symmetric gap
    // for in-process tests. See tests/setup-tsx-loader.ts for full rationale
    // + the failure inventory it closes.
    setupFiles: ['./tests/setup-tsx-loader.ts'],
    // B-429 — fails the run if it leaves a new change under `packages/` (see the file).
    globalSetup: ['./tests/global-packages-clean.ts'],
    // loopzero-test-suite-cleanup followup 2026-06-05 — vitest defaults to
    // running ALL dynamic `await import()` calls through Vite's SSR loader
    // (including those inside framework code like `load-config.ts:68` that
    // import user-authored `loopzero.config.ts` files written to /tmp during
    // tests). Vite cannot resolve URLs outside its server root, so it
    // throws "Cannot find module" even though the file exists. The
    // `server.deps.external` option marks paths matching the predicate
    // as external — Vite hands them back to Node, where tsx/esm
    // (registered by tests/setup-tsx-loader.ts) handles the actual
    // transformation. The OS-tempdir prefix (`/tmp/`, `/var/folders/`,
    // `os.tmpdir()` on linux/mac) covers every test fixture path.
    // Without this hook, ~89 tests fail (LoopZeroConfigError "Cannot find
    // module" cascade) — verified empirically 2026-06-05.
    //
    // The repository itself is left out of the match: a checkout can live under the temp directory
    // (a CI workspace or a git worktree there), and externalizing its own sources would hand the
    // whole suite to Node untransformed, with no `.js` to `.ts` resolution and no `__dirname`.
    server: {
      deps: {
        external: [TEMP_PATH_OUTSIDE_REPO],
      },
    },
    // loopzero-test-suite-cleanup T5 — integration tests spawn `loopzero dev`
    // / `loopzero build` subprocesses that compete for ports + CPU when run
    // in parallel. Empirical: under default parallel `forks` pool, multiple
    // integration files time out at 5-30s waiting for their dev server to
    // bind (port-bind retries, native-binding rebuilds, Vite module graph
    // construction all serialize per-process). singleFork serializes ALL
    // test files, eliminating the contention. Unit tests still benefit
    // from vitest's intra-file parallelism (multiple `it` blocks run
    // concurrently inside one fork). Verified 411/411 pass with this
    // setting; without it 8+ integration files flake on first run.
    pool: 'forks',
    // Vitest 4 removed `poolOptions.forks.singleFork`. The equivalent
    // top-level option is `fileParallelism: false` — disables parallel
    // execution across test files, achieving the same serialization that
    // singleFork delivered. Intra-file parallelism (multiple `it` per file)
    // is preserved (per vitest 4 default behavior).
    // See https://vitest.dev/guide/migration#pool-rework
    //
    // ## Narrowed to the files that actually contend — measured 2026-08-14
    //
    // The rationale above is real, and it is about INTEGRATION tests: they spawn `loopzero dev` /
    // `loopzero build` and fight over ports and CPU. It was verified at 411 tests. The suite is now
    // 5959 tests across 759 files, of which **22** spawn a subprocess — so 737 files were paying a
    // serialization written for 22, on a 12-core machine that ran them one at a time.
    //
    // Measured, same 434 files and the same 3477 assertions, all green both ways:
    //
    //   serial (this setting, globally)  235.5 s
    //   parallel                          30.1 s     ← 7.8×
    //
    // The setting stays — it just applies to the `root-serial` project instead of to everything.
    // The guarantee it was written for is unchanged: integration and smoke files are still
    // serialized among themselves, so no two dev servers race for a port.
    //
    // Honest limit: "green twice in parallel" is evidence, not proof. If an integration-shaped
    // contention ever appears inside `tests/unit`, the file belongs in `root-serial`, not this
    // setting back at the top.
    fileParallelism: false,
    // Declared at the TOP level, not per package, and that placement is load-bearing.
    //
    // Vitest 4 refuses to start when two projects sharing a `sequence.groupOrder` resolve to
    // different `maxWorkers` ("Projects \"create-loopzero\" and \"root\" have different
    // 'maxWorkers'"). Capping the six `packages/*/vitest.config.ts` files individually — which
    // they need for their own standalone `vitest run` — produced exactly that, because the inline
    // `root` project kept the default. Setting it here instead gives every project the same value
    // through `extends: true`, and the package files keep their own copy for standalone runs.
    //
    // The value caps the `root` project measured at 30.1 s above: vitest's default is one fork per
    // core, each booting a full environment, so a run claims the whole machine and anything beside
    // it starves. Leaving 4 cores free scales with the runner rather than hard-coding one host's
    // core count; measured in `loopzero-ui`, the suite ran 73.96 s at 4 workers against 74.36 s at
    // 12, so the parallelism above the cap was already noise.
    maxWorkers: MAX_WORKERS,
    // `testTimeout` covers the wall-clock for individual assertions.
    // Integration tests spawning `loopzero dev` need >5s under load.
    // 30s is generous but bounded — a real hang surfaces well within this window.
    testTimeout: 30_000,
    typecheck: {
      enabled: true,
      include: ['tests/**/*.test-d.ts'],
      tsconfig: './tsconfig.json',
    },
    coverage: {
      provider: 'v8',
      // Write the report even when a test fails (B-700). A `root-serial` file can read
      // `packages/loopzero/dist` while another project rebuilds it, so the coverage leg can go red on
      // that race after `pnpm test` passed the same head. The kit's validator (#1251) re-runs such a
      // failure on its own, and it reads the coverage numbers from this report: without it, a red
      // run leaves nothing to read.
      reportOnFailure: true,
      reporter: ['text', 'html', 'lcov', 'json-summary'],
      reportsDirectory: './coverage',
      include: ['packages/*/src/**/*.{ts,tsx}'],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.test-d.{ts,tsx}',
        '**/types.ts',
        '**/index.ts',
        'packages/*/src/cli/**',
        'packages/*/dist/**',
        // Pure type files — only `interface` / `type` declarations, no runtime.
        'packages/loopzero/src/server/plugin-types.ts',
        // DOM-only React portal — a unit test would only re-test react-dom.createPortal.
        'packages/loopzero/src/devtools/dom/shadow-portal.tsx',
        // DOM bootstrap — `createRoot()` + `document.body.appendChild`.
        // No unit coverage: it is a DOM bootstrap, and asserting on it would only re-test
        // `createRoot` + `appendChild`.
        'packages/loopzero/src/devtools/dom/entry.tsx',
        // React shell over a tested module — same reason as `use-agent.ts` below, and the same
        // shape: it queries the DOM and sequences calls, and every DECISION it would make lives in
        // `scroll-restoration.ts`, which has its own unit tests. Its docblock already states the
        // split ("the part that cannot be covered by a test is deliberately the part with no
        // branches in it"), and the two branches it does carry both predate #421's fix.
        'packages/loopzero/src/router/element-scroll-restoration.tsx',
        // React hook with fetch + ReadableStream — needs @testing-library/react
        // + jsdom that the project does not currently set up. The wire-protocol
        // core is covered by consume-ui-message-stream.ts unit tests.
        'packages/agents/src/client/use-agent.ts',
        // create-loopzero standalone CLI scaffolder — interactive prompts +
        // child_process spawn. The existing exclude `packages/*/src/cli/**`
        // does not match these because create-loopzero's CLI sits in `src/`.
        'packages/create-loopzero/src/cli.ts',
        'packages/create-loopzero/src/install.ts',
      ],
      // On the whole suite only. A `--shard` run covers a slice of the files, so a floor over its
      // map would fail every shard; CI merges the shards' blob reports with `--merge-reports
      // --coverage`, which is no shard run, and the floor applies to that merged map.
      thresholds: isShardRun()
        ? undefined
        : {
            lines: 80,
            functions: 80,
            branches: 75,
            statements: 80,
          },
      // Vitest 4 removed `all: true` — coverage now reports for all included
      // files by default via the `include` field above. See
      // https://vitest.dev/guide/migration.html#removed-options-from-coverage-1
      clean: true,
    },
  },
  resolve: {
    alias: {
      // The prefix trap this file warns about twice, caught once: without this line
      // `loopzero/client/core` matches the `loopzero/client` alias and resolves to
      // `…/src/client/index.ts/core`, which does not exist. The symptom is not a failing
      // test — it is 19 unhandled TypeCheckErrors from `packages/tauri`, so `vitest run`
      // exits 1 with every one of its 7974 tests green. Measured 2026-09-15.
      'loopzero/client/core': path.resolve(__dirname, 'packages/loopzero/src/client/core.ts'),
      'loopzero/client': path.resolve(__dirname, 'packages/loopzero/src/client/index.ts'),
      // B-257 — ABOVE `loopzero/server`, because a string alias matches by PREFIX. Below it,
      // `loopzero/server/rate-limit` resolves to `…/src/server/index.ts/rate-limit`, which does not
      // exist, and the symptom is the one recorded above: type errors in an unrelated package while
      // every test stays green.
      'loopzero/server/rate-limit': path.resolve(
        __dirname,
        'packages/loopzero/src/server/rate-limit/index.ts',
      ),
      // The authoring subpath every generator template imports from, above `loopzero/server` for the
      // same prefix reason: below it, a generated route loaded under vitest failed with "Cannot
      // find package 'loopzero/server/define'".
      'loopzero/server/define': path.resolve(
        __dirname,
        'packages/loopzero/src/server/define/index.ts',
      ),
      'loopzero/server': path.resolve(__dirname, 'packages/loopzero/src/server/index.ts'),
      loopzero: path.resolve(__dirname, 'packages/loopzero/src/index.ts'),
      // M84 — the subpath BEFORE the bar: a string alias matches by prefix, so `loopzero-agents`
      // alone would turn `loopzero-agents/client` into `…/src/index.ts/client`. The same reason
      // `loopzero/client` comes before `loopzero`.
      'loopzero-agents/client/react': path.resolve(
        __dirname,
        'packages/agents/src/client-react-entry.ts',
      ),
      'loopzero-agents/client': path.resolve(__dirname, 'packages/agents/src/client-entry.ts'),
      // M2 — resolve the workspace agent runtime to its SOURCE under vitest, so loopzero
      // production code (mount-agent.ts) and root tests share ONE module instance and
      // never hit a stale dist (mirrors the `loopzero → src` aliases above).
      // M72 — same prefix trap as `/client` above: without this line `loopzero-agents/session`
      // resolves to `…/src/index.ts/session`.
      'loopzero-agents/session': path.resolve(__dirname, 'packages/agents/src/session/index.ts'),
      // Agent configuration, trust and the instruction tree — moved out of `loopzero` (the web
      // package) so an agent builder reaches them from the package they install.
      'loopzero-agents/config': path.resolve(__dirname, 'packages/agents/src/config-entry.ts'),
      // M75 — the hook engine subpath. Every new `loopzero-agents/*` entry needs a line here, ABOVE
      // the bare specifier: a string alias matches by prefix, so without it this resolves to the
      // nonsense path `…/src/index.ts/hooks` instead of erroring.
      // B-386 — code mode, above the bare specifier for the same prefix reason; the more specific
      // `/code-mode-quickjs` first.
      'loopzero-agents/code-mode-quickjs': path.resolve(
        __dirname,
        'packages/agents/src/code-mode-quickjs-entry.ts',
      ),
      'loopzero-agents/code-mode': path.resolve(
        __dirname,
        'packages/agents/src/code-mode-entry.ts',
      ),
      'loopzero-agents/tool-scope': path.resolve(__dirname, 'packages/agents/src/tools/index.ts'),
      'loopzero-agents/mcp-health': path.resolve(
        __dirname,
        'packages/agents/src/mcp-health-entry.ts',
      ),
      'loopzero-agents/commands': path.resolve(__dirname, 'packages/agents/src/commands/index.ts'),
      'loopzero-agents/doctor': path.resolve(__dirname, 'packages/agents/src/doctor/index.ts'),
      'loopzero-agents/usage': path.resolve(__dirname, 'packages/agents/src/usage/index.ts'),
      'loopzero-agents/ask': path.resolve(__dirname, 'packages/agents/src/ask/index.ts'),
      'loopzero-agents/hooks': path.resolve(__dirname, 'packages/agents/src/hooks/index.ts'),
      // M73 — `/persistence`, needed the moment framework code composed the atomic-write and
      // file-lock primitives.
      'loopzero-agents/persistence': path.resolve(
        __dirname,
        'packages/agents/src/persistence-entry.ts',
      ),
      // `/sandbox` reaches the framework through `allowlistedEnv` in the ACP agent environment, and
      // `/testing` through a root test; both resolved to `…/src/index.ts/<subpath>` without a line.
      'loopzero-agents/sandbox': path.resolve(__dirname, 'packages/agents/src/sandbox-entry.ts'),
      'loopzero-agents/testing': path.resolve(__dirname, 'packages/agents/src/testing/index.ts'),
      // The bare specifier MUST stay last: a string alias matches by prefix.
      //
      // Recorded because the comment above has warned about this since M84 and it still caught two
      // more subpaths — `/session` (M72) and `/persistence` (M73). The failure is silent by
      // construction: an unaliased subpath resolves to a nonsense path (`…/src/index.ts/persistence`)
      // instead of erroring, so it surfaces as "cannot find package" far from the cause. Every new
      // `loopzero-agents/*` entry point needs a line HERE, above this one.
      'loopzero-agents': path.resolve(__dirname, 'packages/agents/src/index.ts'),
    },
  },
})
