import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * `--preset=bot`: a team of bots, layered over the default template.
 *
 * A bot app and a chat app share the shell, the config, the toolchain and the conventions, so the
 * layer replaces what is particular to the chat and keeps the rest. A second full template would
 * copy the shared part and drift from it.
 */

/** What the default template has only for its one chat. Nothing in the layer imports these. */
const CHAT_ONLY = [
  'docs',
  'src/app/about',
  'src/app/components',
  'src/app/hooks',
  'src/app/lib/constants.ts',
  'src/app/lib/conversations.ts',
  'src/app/lib/conversations.test.ts',
  'src/app/page.test.tsx',
  'src/server/agents',
  'src/shared',
] as const

/** The files the app cannot start without. Checked first, so a broken build of this package says so. */
const ENTRY_POINTS = [
  'README.md.tmpl',
  'src/app/page.tsx',
  'src/server/agents/bot.ts',
  'src/server/daemons/routines.ts',
  'src/server/daemons/telegram.ts',
] as const

/** The brand's typeface, and what a bot needs to read a page, use a browser and be in Telegram. */
const DEPENDENCIES = {
  '@fontsource-variable/hanken-grotesk': '^5.0.0',
  '@mozilla/readability': '^0.6.0',
  grammy: '^1.30.0',
  linkedom: '^0.18.15',
  'loopzero-gateway': '^0.7.0',
  'loopzero-gateway-agent': '^0.6.0',
  'loopzero-gateway-telegram': '^0.5.0',
  'loopzero-host': '^0.7.1',
  'loopzero-presenter': '^0.3.0',
  'loopzero-sdk-tools': '^0.10.0',
  turndown: '^7.2.5',
} as const

function addDependencies(manifestPath: string): void {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf-8')) as {
    dependencies?: Record<string, string>
  }
  const dependencies = { ...manifest.dependencies, ...DEPENDENCIES }
  writeFileSync(manifestPath, `${JSON.stringify({ ...manifest, dependencies }, null, 2)}\n`)
}

export interface BotPresetOptions {
  /** Where the default template was already copied, before its `*.tmpl` files are filled in. */
  readonly targetDir: string
}

function presetRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '../templates/_bot-preset')
}

/**
 * Put the layer over an app that was just copied from the default template.
 *
 * The caller removes the target when this throws: half a layer is an app that imports files it
 * does not have.
 */
export function applyBotPreset(options: BotPresetOptions): void {
  const from = presetRoot()
  const missing = ENTRY_POINTS.filter((file) => !existsSync(join(from, file)))
  if (missing.length > 0) {
    throw new Error(
      `--preset=bot is incomplete in this build: missing ${missing.join(', ')}. ` +
        'Refusing to scaffold a partial preset.',
    )
  }
  for (const path of CHAT_ONLY) {
    rmSync(join(options.targetDir, path), { recursive: true, force: true })
  }
  cpSync(from, options.targetDir, { recursive: true })
  addDependencies(join(options.targetDir, 'package.json.tmpl'))
}
