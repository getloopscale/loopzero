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
    expect(existsSync(join(targetDir, 'app/page.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'app/layout.tsx'))).toBe(true)
    expect(existsSync(join(targetDir, 'server'))).toBe(true)
    expect(existsSync(join(targetDir, 'tsconfig.json'))).toBe(true)
    expect(existsSync(join(targetDir, 'loopzero.config.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'index.html'))).toBe(true)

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
    expect(pkg.scripts['db:migrate']).toBeDefined()
  })

  it('should produce a working package.json with expected dependencies', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'deps-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.dependencies).toBeDefined()
    expect(pkg.devDependencies).toBeDefined()
    expect(pkg.dependencies.zod).toBeDefined()
    // Rails DX parity: Drizzle + SQLite
    expect(pkg.dependencies['drizzle-orm']).toBeDefined()
    expect(pkg.dependencies['better-sqlite3']).toBeDefined()
    expect(pkg.devDependencies['@types/better-sqlite3']).toBeDefined()
    expect(pkg.devDependencies.vitest).toBeDefined()
    // No @swc/core (no controllers)
    expect(pkg.devDependencies['@swc/core']).toBeUndefined()
  })

  it('should include AGENTS.md in the scaffold', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'agents-test')

    expect(existsSync(join(targetDir, 'AGENTS.md'))).toBe(true)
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
    const page = readFileSync(join(targetDir, 'app/page.tsx'), 'utf-8')
    expect(page).toContain('Hello LoopZero')

    // SDK-dependent deps should be removed
    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.dependencies?.['@getloopscale/loopzero-ui']).toBeUndefined()
    expect(pkg.dependencies?.['@getloopscale/loopzero-sdk']).toBeUndefined()
  })

  it('should use loopzero as main dep without controller-era packages', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'framework-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    // loopzero is the main dep
    expect(pkg.dependencies.loopzero).toMatch(/^\^0\.\d+\.\d+/)
    // @getloopscale/loopzero-http and @getloopscale/loopzero-agents are NOT direct deps (transitive via loopzero)
    expect(pkg.dependencies['@getloopscale/loopzero-http']).toBeUndefined()
    expect(pkg.dependencies['@getloopscale/loopzero-agents']).toBeUndefined()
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
    expect(existsSync(join(targetDir, 'server/routes/health.ts'))).toBe(true)
    // EC-2: no controllers, agents, toolboxes, guards, interceptors, filters, middleware
    expect(existsSync(join(targetDir, 'server/controllers'))).toBe(false)
    expect(existsSync(join(targetDir, 'server/agents'))).toBe(false)
    expect(existsSync(join(targetDir, 'server/toolboxes'))).toBe(false)
    expect(existsSync(join(targetDir, 'server/guards'))).toBe(false)
    expect(existsSync(join(targetDir, 'server/store.ts'))).toBe(false)
  })

  it('should include database layer and health route (clean template)', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'clean-template-test')

    // Database layer (empty schema, connection ready)
    expect(existsSync(join(targetDir, 'server/db/schema.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'server/db/index.ts'))).toBe(true)
    // No demo seed — consumers create their own
    expect(existsSync(join(targetDir, 'server/db/seed.ts'))).toBe(false)

    // Health route only — no demo tasks routes
    expect(existsSync(join(targetDir, 'server/routes/health.ts'))).toBe(true)
    expect(existsSync(join(targetDir, 'server/routes/tasks'))).toBe(false)

    // .gitignore includes data/
    const gitignore = readFileSync(join(targetDir, '.gitignore'), 'utf-8')
    expect(gitignore).toContain('data/')
  })

  it('should include drizzle.config.ts for migrations', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'drizzle-config-test')

    expect(existsSync(join(targetDir, 'drizzle.config.ts'))).toBe(true)
    const config = readFileSync(join(targetDir, 'drizzle.config.ts'), 'utf-8')
    expect(config).toContain("dialect: 'sqlite'")
    expect(config).toContain('./server/db/schema.ts')
    expect(config).toContain('./data/dev.db')
  })

  it('should have drizzle-kit and eslint-plugin-drizzle as devDependencies', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'drizzle-deps-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.devDependencies['drizzle-kit']).toBeDefined()
    expect(pkg.devDependencies['eslint-plugin-drizzle']).toBeDefined()
  })

  it('should have db:migrate and db:generate scripts', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'db-scripts-test')

    const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'))
    expect(pkg.scripts['db:migrate']).toBe('loopzero db migrate')
    expect(pkg.scripts['db:generate']).toBe('loopzero db generate')
    // No db:seed — consumers create their own seed script
    expect(pkg.scripts['db:seed']).toBeUndefined()
  })

  it('should have eslint config with drizzle enforce rules', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'eslint-drizzle-test')

    const eslintConfig = readFileSync(join(targetDir, 'eslint.config.mjs'), 'utf-8')
    expect(eslintConfig).toContain('eslint-plugin-drizzle')
    expect(eslintConfig).toContain('enforce-delete-with-where')
    expect(eslintConfig).toContain('enforce-update-with-where')
  })

  it('should have loopzero.config.ts without httpDecoratorsPlugin', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'config-test')

    const config = readFileSync(join(targetDir, 'loopzero.config.ts'), 'utf-8')
    expect(config).toContain('defineConfig')
    expect(config).not.toContain('httpDecoratorsPlugin')
    expect(config).not.toContain('@getloopscale/loopzero-http')
  })

  it('should import globals.css from app/ not public/', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'css-test')

    expect(existsSync(join(targetDir, 'app/globals.css'))).toBe(true)
    expect(existsSync(join(targetDir, 'public/globals.css'))).toBe(false)
    const layout = readFileSync(join(targetDir, 'app/layout.tsx'), 'utf-8')
    expect(layout).toContain("import './globals.css'")
    expect(layout).not.toContain('<link rel="stylesheet"')
  })

  it('should have clean page.tsx without demo code', () => {
    const targetDir = createTargetDir()

    scaffold(targetDir, 'page-test')

    const page = readFileSync(join(targetDir, 'app/page.tsx'), 'utf-8')
    expect(page).toContain('LoopZero')
    expect(page).not.toContain('tasks')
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

    // 5 skills
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-routes/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-agents/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-database/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-frontend/SKILL.md'))).toBe(true)
    expect(existsSync(join(targetDir, '.claude/skills/loopzero-config/SKILL.md'))).toBe(true)

    // CLAUDE.md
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
