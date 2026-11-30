import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'

import { scaffold } from '../../src/index.js'

describe('scaffold (integration — real template)', () => {
  const tempDirs: string[] = []

  function createTargetDir(): string {
    const dir = join(tmpdir(), `create-loopzero-integration-${randomUUID()}`)
    tempDirs.push(dir)
    return dir
  }

  afterEach(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true })
    }
    tempDirs.length = 0
  })

  it('should produce a valid LoopZero project from the default template', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'integration-test-app')

    // package.json exists with correct name
    const pkgPath = join(targetDir, 'package.json')
    expect(existsSync(pkgPath)).toBe(true)
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'))
    expect(pkg.name).toBe('integration-test-app')
    expect(pkg.version).toBe('0.1.0')
    expect(pkg.type).toBe('module')

    // Core template structure
    expect(existsSync(join(targetDir, 'src/app/page.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/layout.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server'))).toBe(true)
    expect(existsSync(join(targetDir, 'tsconfig.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'loopzero.config.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'index.html'))).toBe(true)

    // Agent-centered structure: the agent file + the folders it composes live
    // together under `agents/`, clean-named. The folder-semantic scanner serves only `chat.ts`;
    // `prompts/`, `tools/`, `skills/` are that concern, NOT phantom /api/agents/tools/weather routes.
    expect(existsSync(join(targetDir, 'src/server/agents/chat.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/agents/prompts/instructions.ts'))).toBe(true)
    // A real, working set — two tools (a remote HTTP one + a local one) and a real skill.
    expect(existsSync(join(targetDir, 'src/server/agents/tools/weather.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/agents/tools/current-time.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/agents/skills/daily-briefing.ts'))).toBe(true)
    // The skill uses the real skills feature (Skill.create), not a dead Markdown note.
    expect(
      readFileSync(join(targetDir, 'src/server/agents/skills/daily-briefing.ts'), 'utf-8'),
    ).toContain('Skill.create(')
    // chat.ts composes persona + tools + the skill. ONE `.skills([...])` call registers the inline skill
    // into the `<skills>` block AND auto-provisions the `skill_read` tool (no separate wiring needed).
    const chat = readFileSync(join(targetDir, 'src/server/agents/chat.ts'), 'utf-8')
    expect(chat).toContain('BASE_INSTRUCTIONS')
    expect(chat).toContain('.tool(weatherTool)')
    expect(chat).toContain('.tool(currentTimeTool)')
    expect(chat).toContain('.skills([dailyBriefingSkill])')
    // shared/ — one source of truth for cross-layer branding, imported by the agent + the frontend.
    // The frontend consumes it from `app/lib/constants.ts`. The web app is organized type-based: the route
    // surface (page/layout/…) at the app root, plus `components/`, `hooks/`, `lib/` — none of which are
    // routes (a folder is only served when it holds a `page`/`layout`/… file).
    expect(existsSync(join(targetDir, 'src/shared/agent.ts'))).toBe(true)
    expect(readFileSync(join(targetDir, 'src/app/lib/constants.ts'), 'utf-8')).toContain(
      "from '../../shared/agent'",
    )
    // components/ (real UI split), hooks/ (the transcript hook), lib/ (constants).
    expect(existsSync(join(targetDir, 'src/app/components/ChatPanel.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/components/Composer.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/components/Sidebar.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/components/TopBar.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/hooks/use-transcript.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/app/lib/constants.ts'))).toBe(true)
    // A second, self-documenting screen (`/about`), linked from the sidebar, shows how the app grows. Both use
    // LoopZero's own client primitives (`Link` with prefetch, `Metadata` for the title), not raw react-router.
    expect(existsSync(join(targetDir, 'src/app/about/page.tsx'))).toBe(true)
    const sidebar = readFileSync(join(targetDir, 'src/app/components/Sidebar.tsx'), 'utf-8')
    expect(sidebar).toContain("from 'loopzero/client'")
    expect(sidebar).toContain('prefetch')
    expect(readFileSync(join(targetDir, 'src/app/about/page.tsx'), 'utf-8')).toContain('Metadata')
    // The page is the composition root: pulls transcript state from the hook, lays out the components.
    const pageSrc = readFileSync(join(targetDir, 'src/app/page.tsx'), 'utf-8')
    expect(pageSrc).toContain('useChatTranscript')
    expect(pageSrc).toContain('./components/ChatPanel')
    expect(pageSrc).toContain('./hooks/use-transcript')
    expect(readFileSync(join(targetDir, 'src/app/hooks/use-transcript.ts'), 'utf-8')).toContain(
      'useAgent',
    )
    // layout.tsx composes the sidebar and the top bar, and shares the conversation list with the page.
    const layoutSrc = readFileSync(join(targetDir, 'src/app/layout.tsx'), 'utf-8')
    expect(layoutSrc).toContain("from './components/Sidebar'")
    expect(layoutSrc).toContain("from './components/TopBar'")
    expect(layoutSrc).toContain('ConversationsProvider')
    // The conversation continues on the server under the id the list stored.
    expect(readFileSync(join(targetDir, 'src/app/hooks/use-transcript.ts'), 'utf-8')).toContain(
      'chatId: conversationId',
    )
    // A reply is Markdown. Without these the renderer shows the raw source, `###` and `**` included.
    const scaffolded = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8')) as {
      dependencies: Record<string, string>
    }
    for (const name of [
      'mdast-util-from-markdown',
      'mdast-util-gfm',
      'micromark-extension-gfm',
      'mdast-util-to-hast',
      'hast-util-sanitize',
      'hast-util-to-jsx-runtime',
      'shiki',
    ]) {
      expect(scaffolded.dependencies[name], name).toBeDefined()
    }
    // docs/ — the structure is documented.
    expect(existsSync(join(targetDir, 'docs/ARCHITECTURE.md'))).toBe(true)

    // .gitignore renamed from _gitignore
    expect(existsSync(join(targetDir, '.gitignore'))).toBe(true)
    expect(existsSync(join(targetDir, '_gitignore'))).toBe(false)

    // No leftover .tmpl files
    expect(existsSync(join(targetDir, 'package.json.tmpl'))).toBe(false)
    expect(existsSync(join(targetDir, 'README.md.tmpl'))).toBe(false)
  })

  it('should produce a valid README.md with project name substituted', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'readme-test')

    const readme = readFileSync(join(targetDir, 'README.md'), 'utf-8')
    expect(readme).toContain('readme-test')
    expect(readme).not.toContain('{{name}}')
  })

  it('should produce a working package.json with expected scripts', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'scripts-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.scripts).toBeDefined()
    expect(pkg.scripts.dev).toBeDefined()
    expect(pkg.scripts.build).toBeDefined()
    expect(pkg.scripts.start).toBeDefined()
    expect(pkg.scripts.test).toBe('vitest run')
    expect(pkg.scripts.lint).toBeDefined()
  })

  it('should produce a working package.json with expected dependencies', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'deps-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.dependencies).toBeDefined()
    expect(pkg.devDependencies).toBeDefined()
    expect(pkg.dependencies.zod).toBeDefined()
    // Chat-surface default (ADR 0026): loopzero-sdk runtime + loopzero-ui components
    expect(pkg.dependencies['loopzero-sdk']).toBeDefined()
    expect(pkg.dependencies['loopzero-ui']).toBeDefined()
    expect(pkg.devDependencies.tailwindcss).toBeDefined()
    expect(pkg.devDependencies['@tailwindcss/vite']).toBeDefined()
    expect(pkg.devDependencies.vitest).toBeDefined()
    // No @swc/core (no controllers)
    expect(pkg.devDependencies['@swc/core']).toBeUndefined()
  })

  it('should include .env.example', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'env-test')

    expect(existsSync(join(targetDir, '.env.example'))).toBe(true)
  })

  it('should produce a bare scaffold with Hello LoopZero page', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'bare-test', 'default', { bare: true })

    // page.tsx should have Hello LoopZero
    const page = readFileSync(join(targetDir, 'src/app/page.tsx'), 'utf-8')
    expect(page).toContain('Hello LoopZero')

    // SDK-dependent deps should be removed
    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.dependencies?.['loopzero-ui']).toBeUndefined()
    expect(pkg.dependencies?.['loopzero-sdk']).toBeUndefined()
    // The chat frontend surface imports loopzero-ui — --bare must drop it all (components/hooks/lib),
    // not leave dead folders referencing a removed dep. layout.tsx is rewritten to an unstyled shell.
    expect(existsSync(join(targetDir, 'src/app/components'))).toBe(false)
    expect(existsSync(join(targetDir, 'src/app/hooks'))).toBe(false)
    expect(existsSync(join(targetDir, 'src/app/lib'))).toBe(false)
    expect(existsSync(join(targetDir, 'src/app/about'))).toBe(false)
    const bareLayout = readFileSync(join(targetDir, 'src/app/layout.tsx'), 'utf-8')
    expect(bareLayout).not.toContain('loopzero-ui')
    expect(bareLayout).not.toContain('./components/')
    expect(existsSync(join(targetDir, 'src/app/app.css'))).toBe(false)
    const barePackage = readFileSync(join(targetDir, 'package.json'), 'utf-8')
    expect(barePackage).not.toContain('shiki')
    expect(barePackage).not.toContain('mdast-util')
  })

  it('should use loopzero as main dep without controller-era packages', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'framework-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    // loopzero is the main dep
    expect(pkg.dependencies.loopzero).toMatch(/^\^\d+\.\d+\.\d+$/)
    // loopzero-http is NOT a direct dep (transitive via loopzero).
    expect(pkg.dependencies['loopzero-http']).toBeUndefined()
    // loopzero-agents IS a direct dep since M3 — the agents/*.ts convention
    // imports `defineAgent` from it (the proprietary in-loopzero surface was removed).
    expect(pkg.dependencies['loopzero-agents']).toMatch(/^\^\d+\.\d+\.\d+/)
    // reflect-metadata is NOT a direct dep (loopzero handles it internally)
    expect(pkg.dependencies['reflect-metadata']).toBeUndefined()
    // @swc/core is NOT needed (no controllers — defineRoute only)
    expect(pkg.devDependencies['@swc/core']).toBeUndefined()
    // Scripts use loopzero CLI
    expect(pkg.scripts.dev).toBe('loopzero dev')
    expect(pkg.scripts.build).toBe('loopzero build')
    expect(pkg.scripts.start).toBe('loopzero start')
  })

  it('should include loopzero.config.ts and index.html, not controllers', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'structure-test')

    expect(existsSync(join(targetDir, 'loopzero.config.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'index.html'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/routes/health.ts'))).toBe(true)
    // EC-2: no controllers, agents, toolboxes, guards, interceptors, filters, middleware
    expect(existsSync(join(targetDir, 'src/server/controllers'))).toBe(false)
    // `src/server/agents` is NOT in this list any more, and its absence from it is the point of the
    // move: agents are part of this backend, so the one directory the scaffold does generate under
    // `server/` is theirs. What EC-2 still means is that no EMPTY structure is generated — every
    // directory below has no file to justify it.
    expect(existsSync(join(targetDir, 'src/server/agents/chat.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/toolboxes'))).toBe(false)
    expect(existsSync(join(targetDir, 'src/server/guards'))).toBe(false)
    expect(existsSync(join(targetDir, 'src/server/store.ts'))).toBe(false)
  })

  it('should include chat + health routes and no database layer (chat-surface default, ADR 0026)', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'clean-template-test')

    // Chat-surface default ships the canonical agents/chat.ts + a health route.
    expect(existsSync(join(targetDir, 'src/server/agents/chat.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'src/server/routes/health.ts'))).toBe(true)
    // No demo tasks routes
    expect(existsSync(join(targetDir, 'src/server/routes/tasks'))).toBe(false)
    // No bundled database layer — the chat surface is db-agnostic (consumers
    // wire their own persistence). Drizzle/SQLite were removed with the
    // default-only (ADR 0023) + chat-surface (ADR 0026) reshape.
    expect(existsSync(join(targetDir, 'src/server/db'))).toBe(false)
    expect(existsSync(join(targetDir, 'drizzle.config.ts'))).toBe(false)
  })

  it('should NOT ship Drizzle deps, scripts, or eslint rules (db removed, ADR 0023/0026)', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'no-drizzle-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.dependencies['drizzle-orm']).toBeUndefined()
    expect(pkg.dependencies['better-sqlite3']).toBeUndefined()
    expect(pkg.devDependencies['drizzle-kit']).toBeUndefined()
    expect(pkg.devDependencies['eslint-plugin-drizzle']).toBeUndefined()
    expect(pkg.scripts['db:migrate']).toBeUndefined()
    expect(pkg.scripts['db:generate']).toBeUndefined()

    // eslint.config.mjs must not reference the (uninstalled) drizzle plugin —
    // otherwise `npm run lint` in the scaffolded app would crash.
    const eslintConfig = readFileSync(join(targetDir, 'eslint.config.mjs'), 'utf-8')
    expect(eslintConfig).not.toContain('drizzle')
  })

  it('should have loopzero.config.ts without httpDecoratorsPlugin', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'config-test')

    const config = readFileSync(join(targetDir, 'loopzero.config.ts'), 'utf-8')
    // The template uses the fluent `config().build()` API (was `defineConfig`); the intent of this test
    // is that loopzero.config.ts wires NO httpDecoratorsPlugin / loopzero-http.
    expect(config).toContain('config(')
    expect(config).not.toContain('httpDecoratorsPlugin')
    expect(config).not.toContain('loopzero-http')
  })

  it('should import loopzero-ui styles in the layout (chat-surface default)', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'css-test')

    // Chat-surface default uses Tailwind v4 + loopzero-ui's bundled stylesheet
    // (zero-config) — there is no hand-written app/globals.css to maintain.
    const layout = readFileSync(join(targetDir, 'src/app/layout.tsx'), 'utf-8')
    expect(layout).toContain("import 'loopzero-ui/styles.css'")
    expect(layout).not.toContain('<link rel="stylesheet"')
  })

  it('should ship a chat-surface page.tsx without demo CRUD code', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'page-test')

    const page = readFileSync(join(targetDir, 'src/app/page.tsx'), 'utf-8')
    // The page is the composition root: it lays out the ChatPanel + Composer components and pulls transcript
    // state from `useChatTranscript` (the hook wraps the M2 `useAgent`). loopzero-ui lives in the components.
    expect(page).toContain('ChatPanel')
    expect(page).toContain('useChatTranscript')
    expect(readFileSync(join(targetDir, 'src/app/components/ChatPanel.tsx'), 'utf-8')).toContain(
      'loopzero-ui',
    )
    expect(readFileSync(join(targetDir, 'src/app/hooks/use-transcript.ts'), 'utf-8')).toContain(
      'useAgent',
    )
    expect(page).not.toContain('useAgentStream')
    // No leftover task-CRUD demo code
    expect(page).not.toContain('createTask')
  })

  it('should scaffold .claude/ with skills and settings', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'claude-test')

    // .claude/ directory created (renamed from dot-claude/)
    expect(existsSync(join(targetDir, '.claude'))).toBe(true)
    expect(existsSync(join(targetDir, 'dot-claude'))).toBe(false)

    // Settings
    expect(existsSync(join(targetDir, '.claude/settings.json'))).toBe(true)
    const settings = JSON.parse(readFileSync(join(targetDir, '.claude/settings.json'), 'utf-8'))
    expect(settings.permissions.deny).toContain('Read(.env*)')

    // Rules
    expect(existsSync(join(targetDir, '.claude/rules/loopzero-conventions.md'))).toBe(true)

    // One skill per surface a scaffolded app actually has. `loopzero-gateways` was missing while the
    // gateway packages existed and shipped: a new user's scaffold said nothing about them, and the
    // gateways' own README said nothing about the framework (loopzero-gateways B-011).
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-gateways/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-routes/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-agents/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-database/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-frontend/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-config/SKILL.md'))).toBe(true)

    expect(existsSync(join(targetDir, 'CLAUDE.md'))).toBe(true)
    const claudeMd = readFileSync(join(targetDir, 'CLAUDE.md'), 'utf-8')
    expect(claudeMd).toContain('@AGENTS.md')
  })

  it('should preserve non-tmpl files from the template', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'preserve-test')

    // .prettierrc, eslint.config.mjs, tsconfig.json are not .tmpl files
    expect(existsSync(join(targetDir, '.prettierrc'))).toBe(true)
    expect(existsSync(join(targetDir, 'eslint.config.mjs'))).toBe(true)
    expect(existsSync(join(targetDir, 'tsconfig.json'))).toBe(true)
  })
})
