import {
  cpSync,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { writeScaffoldFile } from './write-file.js'

// ESM has no CJS `__dirname` global — derive it (mirrors src/index.ts + src/scaffold-services.ts). Without
// this the published bundle throws `__dirname is not defined` at runtime (vitest provides the global, so the
// unit tests never caught it — only running `npx create-loopzero --surface tui` for real surfaced it).
const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * M45 — `create-loopzero --surface web|tui|desktop|cli`.
 *
 * A FLAG-driven additive scaffold (mirrors `--backend` / `scaffoldServices`), NOT a new top-level
 * template. `web` is the default (the existing web app — no-op).
 * `tui` / `desktop` copy a template fragment (`templates/surfaces/<kind>/`) onto the scaffolded default,
 * mutate `package.json` (drop web-only deps, add surface deps + scripts), and remove the web UI. Each
 * scaffolded surface consumes the agent via the M41/M42/M44 UNIFIED client, not the raw
 * seam. All Tauri/Ink boilerplate lives HERE in the scaffolder templates — framework core stays agnostic.
 */
export type SurfaceKind = 'web' | 'tui' | 'desktop' | 'cli'

const VALID_SURFACES = ['web', 'tui', 'desktop', 'cli'] as const

/**
 * Web-only deps dropped for the tui/desktop surfaces (they ship no web UI). `react-router` is NOT dropped
 * — `loopzero` declares it a REQUIRED peer, so removing it breaks `npm install` (ERESOLVE). `ai` is NOT
 * dropped either: although the tui's RENDER is ai-free (`loopzero-tui` + `useAgentTimeline`), loopzero's
 * in-process agent runtime (`streamAgentTurnInProcess` → the UIMessageStream protocol) imports `ai` at
 * RUNTIME, so every surface that runs an agent must keep it installed.
 */
const WEB_ONLY_DEPS = ['loopzero-ui', 'lucide-react'] as const
const WEB_ONLY_DEV_DEPS = ['tailwindcss', '@tailwindcss/vite', 'tailwindcss-animate'] as const
/** Web UI files removed for the tui/desktop surfaces. */
// `src/app`, not `app`: the web UI moved under `src/` with the rest of the project. A surface that
// drops the web UI must still find it, and a stale name here removes NOTHING while every assertion
// about "the web UI is gone" keeps passing on a directory nobody looked for.
const WEB_ONLY_FILES = ['src/app', 'index.html', 'tailwind.config.ts', 'postcss.config.js'] as const

interface SurfaceConfig {
  /** The template fragment dir under `templates/surfaces/`. */
  fragment: string
  /** Deps ADDED for this surface. */
  deps: Record<string, string>
  /** Dev deps ADDED for this surface. */
  devDeps: Record<string, string>
  /** Scripts SET for this surface (override the web dev/build). */
  scripts: Record<string, string>
  /** `tsconfig.json` `include` for this surface (the default's `app/**` is removed with the web UI). */
  tsconfigInclude: string[]
  /**
   * Files of the web UI this surface keeps, as `[from, to]` paths in the project, copied before the web UI
   * is removed. One copy of the code, in the default template, rather than one per surface.
   */
  keptFromWeb?: readonly (readonly [from: string, to: string])[]
}

const SURFACE_CONFIG: Record<Exclude<SurfaceKind, 'web'>, SurfaceConfig> = {
  tui: {
    fragment: 'tui',
    // `loopzero-tui` renders the conversation via `<AgentTimeline>` (Markdown + fenced code + collapsible
    // tool cards — the Claude-Code render), projected from `useAgent().thread` by the ai-free
    // `useAgentTimeline` (structural `UIMessageLike`) — so the TUI's own code + `loopzero-tui` never
    // import `ai`. `ai` is still declared because loopzero's in-process agent runtime
    // (`streamAgentTurnInProcess` → the UIMessageStream protocol) imports it at RUNTIME. `ink@7` is the
    // React-19 line (ink@5 crashes on React 19 with `ReactCurrentOwner`; the default template pins react@19;
    // ink@6.0.0+ moved its peer to react>=19), matching loopzero-tui's own ink@^7.1.0 so the app's
    // `import 'ink'` dedupes to one React-19 ink. `figlet` (banner ASCII) + `lowlight` (code highlight) are
    // loopzero-tui PEERS the app relies on — declared so pnpm (which never auto-installs peers) resolves them.
    deps: {
      'loopzero-tui': '^0.1.0',
      ink: '^7.1.0',
      ai: '^7.0.0',
      figlet: '^1.7.0',
      lowlight: '^3.0.0',
    },
    devDeps: { tsx: '^4.19.0', esbuild: '^0.28.2', 'create-loopzero': '^0.1.0' },
    scripts: {
      dev: 'tsx tui/main.tsx',
      start: 'tsx tui/main.tsx',
      // A visual reference of every tool render state (pending/running/success/failed/…) — no agent needed.
      'demo:tools': 'tsx tui/tool-variations.tsx',
      // A terminal app runs from source through `tsx` and has no artifact to bundle, so `build`
      // means "typecheck" here. It is SET rather than left alone because the default template's
      // `loopzero build` requires `app/`, which `WEB_ONLY_FILES` removes two steps later — leaving a
      // script whose first act is to demand a directory this scaffold just deleted
      // (getloopscale/loopzero#374).
      build: 'tsc --noEmit',
      // Optional: one runnable ESM file at dist/<app>.mjs (see build-bin.mjs).
      'build:bin': 'node build-bin.mjs',
    },
    tsconfigInclude: [
      'tui/**/*.ts',
      'tui/**/*.tsx',
      // `src/server/**` covers the agents too: they live at `src/server/agents` now, because an
      // agent is an entry point of this backend rather than a second one beside it.
      'src/server/**/*.ts',
      'src/shared/**/*.ts',
    ],
  },
  cli: {
    fragment: 'cli',
    // `loopzero-agents/commands` holds `runHeadlessTurn` / `readHeadlessPrompt`. `ai` stays because
    // loopzero's in-process agent runtime imports it at RUNTIME.
    // 16.13.0 is the first release that exports them (16.12.0 does not).
    deps: { 'loopzero-agents': '^0.1.0', ai: '^7.0.0' },
    devDeps: { tsx: '^4.19.0' },
    scripts: {
      dev: 'tsx cli/main.ts',
      start: 'tsx cli/main.ts',
      // Runs from source through `tsx`; `build` means "typecheck" (same reasoning as the tui, #374).
      build: 'tsc --noEmit',
    },
    tsconfigInclude: ['cli/**/*.ts', 'src/server/**/*.ts', 'src/shared/**/*.ts'],
  },
  desktop: {
    fragment: 'desktop',
    // M47: the webview is a React app rendering with `loopzero-ui`, driven by `useAgent` over a
    // `ChannelTransport` whose source is `loopzero-tauri`'s `createTauriChannelSource`; the Node sidecar
    // runs the turn via `loopzero-tauri/sidecar`. `ai` = the UIMessageStream reader + UIMessage type (was
    // transitive via `loopzero-ui`, re-added explicitly here). react/react-dom are inherited from the default.
    // Same rich surface as the web default, so the same UI deps: `loopzero-ui` (Button and the agent
    // components) and `lucide-react` (icons), at the web template's versions. `loopzero-ui` components
    // self-style via the precompiled sheet.
    deps: {
      'loopzero-ui': '^0.12.0',
      'loopzero-tauri': '^0.1.0',
      'lucide-react': '^1.16.0',
      ai: '^7.0.0',
    },
    // `vite` and `@vitejs/plugin-react` are NOT set here: the default template already declares them
    // at the majors `loopzero` peers. A `vite@^6` override here made `npm install` fail with ERESOLVE
    // against the framework's `vite@^7.3.8` peer (getloopscale/loopzero#167).
    devDeps: {
      tsx: '^4.19.0',
      '@tauri-apps/cli': '^2.0.0',
    },
    scripts: {
      dev: 'tauri dev',
      tauri: 'tauri',
      // The real build, and the reason it must be declared: the inherited `loopzero build` requires
      // `app/`, which this surface removes (getloopscale/loopzero#374). `tauri.conf.json`'s
      // `beforeBuildCommand` already chains the frontend and the sidecar, so this is the whole
      // build rather than a shortcut past two of its steps.
      build: 'tauri build',
      'build:frontend': 'vite build frontend',
      // Generates the Tauri externalBin launcher (src-tauri/binaries/loopzero-sidecar-<triple>) the Rust
      // shell spawns. Wired into tauri.conf.json beforeDev/BuildCommand — regenerated each launch.
      'build:sidecar': 'node build-sidecar.mjs',
    },
    // The webview renders the same `useAgent` thread with the same `<ChatMessage>` as the web page, so it
    // needs the same projection from the wire message to the renderer's message (getloopscale/loopzero#168).
    keptFromWeb: [['src/app/lib/renderable.ts', 'frontend/src/renderable.ts']],
    tsconfigInclude: [
      'sidecar/**/*.ts',
      'frontend/src/**/*.ts',
      'frontend/src/**/*.tsx',
      // `src/server/**` covers the agents too: they live at `src/server/agents` now, because an
      // agent is an entry point of this backend rather than a second one beside it.
      'src/server/**/*.ts',
      'src/shared/**/*.ts',
    ],
  },
}

/** Parse `--surface <kind>` / `--surface=<kind>`; default `web`. Fail-fast on an unknown value. */
export function parseSurfaceFlags(args: string[]): SurfaceKind {
  let surface: SurfaceKind = 'web'
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? ''
    let value: string | undefined
    if (a === '--surface') {
      value = args[i + 1]
      i++
    } else if (a.startsWith('--surface=')) {
      value = a.slice('--surface='.length)
    }
    if (value === undefined) continue
    if (!(VALID_SURFACES as readonly string[]).includes(value)) {
      throw new Error(
        `unknown --surface value: '${value}'. Valid options: ${VALID_SURFACES.join(', ')}.`,
      )
    }
    surface = value as SurfaceKind
  }
  return surface
}

/** Locate the fragment dir shipped alongside the compiled scaffolder. */
function getSurfaceFragmentDir(fragment: string): string {
  return resolve(__dirname, '../templates/surfaces', fragment)
}

/** Recursively substitute `{{name}}` in `.tmpl` files (mirrors scaffoldServices). */
function substituteTmpls(dir: string, projectName: string): void {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      substituteTmpls(full, projectName)
      continue
    }
    if (entry.endsWith('.tmpl')) {
      const content = readFileSync(full, 'utf-8').replace(/\{\{name\}\}/g, projectName)
      writeScaffoldFile(full.replace(/\.tmpl$/, ''), content)
      unlinkSync(full)
    }
  }
}

interface ApplySurfaceOptions {
  targetDir: string
  projectName: string
  surface: SurfaceKind
  /** Test-only: force a failure to exercise the caller's rollback (mirrors --bare `_testForceError`). */
  _testForceError?: string
}

interface PartialPackageJson {
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  scripts?: Record<string, string>
  [key: string]: unknown
}

/**
 * Apply a surface onto a freshly-scaffolded default template. `web` is a no-op (the default IS web).
 * `tui`/`desktop` copy the fragment, drop web-only deps + UI, and add the surface's deps/scripts. Throws
 * on any failure so the CLI can roll the whole target dir back (EC-4), exactly like `--bare`.
 */
export function applySurface(options: ApplySurfaceOptions): void {
  if (options._testForceError !== undefined) {
    throw new Error(`Forced surface failure: ${options._testForceError}`)
  }
  if (options.surface === 'web') return

  const cfg = SURFACE_CONFIG[options.surface]
  const src = getSurfaceFragmentDir(cfg.fragment)
  if (!existsSync(src)) {
    throw new Error(`surface fragment not found: ${src}`)
  }

  // 1. Copy the fragment onto the target, then substitute {{name}}.
  cpSync(src, options.targetDir, { recursive: true })
  substituteTmpls(options.targetDir, options.projectName)

  // 2. Keep what the surface reuses from the web UI, then remove the web UI (a tui/desktop app ships no
  // web surface).
  for (const [from, to] of cfg.keptFromWeb ?? []) {
    const source = join(options.targetDir, from)
    if (!existsSync(source)) {
      throw new Error(`surface ${options.surface} needs ${from}, which is missing`)
    }
    writeScaffoldFile(join(options.targetDir, to), readFileSync(source, 'utf-8'))
  }
  for (const rel of WEB_ONLY_FILES) {
    const p = join(options.targetDir, rel)
    if (existsSync(p)) rmSync(p, { recursive: true, force: true })
  }

  // 3. Mutate package.json: drop web-only deps, add surface deps + scripts.
  const pkgPath = join(options.targetDir, 'package.json')
  if (existsSync(pkgPath)) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as PartialPackageJson
    pkg.dependencies = { ...dropKeys(pkg.dependencies, WEB_ONLY_DEPS), ...cfg.deps }
    pkg.devDependencies = { ...dropKeys(pkg.devDependencies, WEB_ONLY_DEV_DEPS), ...cfg.devDeps }
    pkg.scripts = { ...(pkg.scripts ?? {}), ...cfg.scripts }
    writeScaffoldFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
  }

  // 4. Point `tsconfig.json` `include` at the surface's source (the default's `app/**` went with the web
  // UI) — so `tsc` in the generated project type-checks the surface entry files (the unified-client wiring).
  const tsconfigPath = join(options.targetDir, 'tsconfig.json')
  if (existsSync(tsconfigPath)) {
    const tsconfig = JSON.parse(readFileSync(tsconfigPath, 'utf-8')) as { include?: string[] }
    tsconfig.include = cfg.tsconfigInclude
    writeScaffoldFile(tsconfigPath, `${JSON.stringify(tsconfig, null, 2)}\n`)
  }
}

/** Return a copy of `record` without `keys` (no dynamic `delete` — filter-rebuild). */
function dropKeys(
  record: Record<string, string> | undefined,
  keys: readonly string[],
): Record<string, string> {
  return Object.fromEntries(Object.entries(record ?? {}).filter(([k]) => !keys.includes(k)))
}
