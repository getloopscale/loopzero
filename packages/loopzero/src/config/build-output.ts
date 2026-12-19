/**
 * Where LoopZero writes what it generates, and where an earlier version wrote it.
 *
 * The project's `.loopzero/` holds what a person writes and commits: `LOOPZERO.md`, `rules/`,
 * `personalities/`, `skills/`, `agents/`, `commands/`, `hooks.json` and `config.json`. Everything
 * `loopzero build`, `loopzero dev`, `loopzero types` and the Vite plugins generate goes to
 * `<project>/node_modules/.loopzero/` instead, the way other tools keep generated code under
 * `node_modules/.<tool>`: git, editors, linters and formatters already ignore it, and a fresh install
 * starts from a clean slate.
 *
 * An earlier version wrote the build into `<project>/.loopzero/`; `legacy-build-output.ts` reads
 * it for one minor version.
 *
 * Constants only, with no imports: the config schema and deployed entries reach this module, and a
 * `node:` import here would follow them onto runtimes that have no filesystem.
 */
/** The default build output directory, relative to the project root. `distDir` defaults to it. */
export const BUILD_OUTPUT_DIR = 'node_modules/.loopzero'

/** Where an earlier version wrote the build output, relative to the project root. */
export const LEGACY_BUILD_OUTPUT_DIR = '.loopzero'

/** The command that moves an earlier layout to this one. Named in every fallback warning. */
export const MIGRATE_LAYOUT_COMMAND = 'loopzero migrate layout'

/**
 * The relative path from a directory directly under {@link BUILD_OUTPUT_DIR} (a deploy target's
 * output, such as `node_modules/.loopzero/cloudflare/`) back to the project root.
 *
 * A generated entry written there imports the project's own route, agent and plugin modules by a
 * path relative to itself, so the prefix is derived from the directory's depth rather than written
 * by hand: a hand-written `../../` was correct only while the output sat one level down.
 */
export const TARGET_DIR_TO_PROJECT_ROOT = '../'.repeat(BUILD_OUTPUT_DIR.split('/').length + 1)

/**
 * What the framework generates at the top level of the build output directory. `loopzero migrate
 * layout` deletes exactly these names from a legacy `.loopzero/` and nothing else, so a file a person
 * wrote there is never touched.
 */
export const GENERATED_BUILD_OUTPUT_ENTRIES = [
  // Declarations for the virtual modules (`@loopzero/client`, `@loopzero/actions`, `@loopzero/agents`).
  'client.d.ts',
  'actions.d.ts',
  'agents.d.ts',
  // Build manifests read by `loopzero start` and the deploy adapters.
  'manifest.json',
  'crons.json',
  'jobs.json',
  'daemons.json',
  'services.json',
  'controllers.json',
  'openapi.json',
  // Bundles: the client, the SSR server, compiled controllers and each deploy target's output.
  'client',
  'server',
  'controllers',
  'static',
  'bun',
  'cloudflare',
  'aws',
  'vercel',
  'netlify',
  // The local service harness the node target writes when polyglot services are declared.
  'docker-compose.yml',
  'Caddyfile',
] as const
