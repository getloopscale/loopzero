#!/usr/bin/env node
// Entry of a personal assistant on LoopZero.
//   node main.mjs onboard [--yes] [--model <id>] [--key-from-env <NAME>] [--telegram] [--force]
//   node main.mjs                      run the assistant (stops cleanly on SIGINT / SIGTERM)
//   node main.mjs token                print the link that opens the web chat
//   node main.mjs daemon install|uninstall|status|restart|logs
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { daemonCommands, serviceBackend } from 'loopzero-host/service'

import {
  APP,
  CONFIG_VARIABLE,
  DEFAULT_MODEL,
  DEFAULT_WEBCHAT_PORT,
  KEYS,
  STATE_DIR_VARIABLE,
  config,
} from './app.mjs'
import { createAssistant } from './assistant.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const home = homedir()

function stateDir(env) {
  const explicit = env[STATE_DIR_VARIABLE]
  return explicit !== undefined && explicit !== '' ? explicit : join(home, '.local', 'state', APP)
}

async function onboard(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      yes: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      telegram: { type: 'boolean', default: false },
      model: { type: 'string' },
      'key-from-env': { type: 'string' },
      'telegram-token-from-env': { type: 'string' },
      'telegram-owner': { type: 'string' },
    },
  })
  const telegram = values.telegram || values['telegram-token-from-env'] !== undefined
  if (values.yes && values['key-from-env'] === undefined) {
    throw new Error(
      'onboard --yes needs --key-from-env <NAME>: the environment variable that holds the model key',
    )
  }
  const { path } = await config.onboard(
    { stdin: process.stdin, stdout: process.stdout, env: process.env, homeDir: home },
    {
      interactive: !values.yes,
      force: values.force,
      only: [
        KEYS.model,
        KEYS.modelKey,
        KEYS.webchatToken,
        KEYS.webchatPort,
        ...(telegram ? [KEYS.telegramToken, KEYS.telegramOwner] : []),
      ],
      answers: {
        ...(values.yes || values.model !== undefined
          ? { [KEYS.model]: values.model ?? DEFAULT_MODEL }
          : {}),
        ...(values.yes ? { [KEYS.webchatPort]: DEFAULT_WEBCHAT_PORT } : {}),
        ...(values['telegram-owner'] === undefined
          ? {}
          : { [KEYS.telegramOwner]: values['telegram-owner'] }),
      },
      secretFromEnv: {
        ...(values['key-from-env'] === undefined
          ? {}
          : { [KEYS.modelKey]: values['key-from-env'] }),
        ...(values['telegram-token-from-env'] === undefined
          ? {}
          : { [KEYS.telegramToken]: values['telegram-token-from-env'] }),
      },
      prompts: {
        [KEYS.model]: { question: 'Model', default: DEFAULT_MODEL },
        [KEYS.modelKey]: { question: "The model provider's API key" },
        [KEYS.webchatPort]: { question: 'Port of the web chat', default: DEFAULT_WEBCHAT_PORT },
        [KEYS.telegramToken]: { question: 'Telegram bot token (from @BotFather)' },
        [KEYS.telegramOwner]: { question: 'Your numeric Telegram user id' },
      },
    },
  )
  console.log(`Wrote ${path}`)
  console.log('Start it with: node main.mjs    Then open the link printed by: node main.mjs token')
}

function token() {
  config.load(process.env, home)
  const value = process.env[KEYS.webchatToken]
  if (value === undefined || value === '')
    throw new Error('No web chat token yet. Run: node main.mjs onboard')
  const port = process.env[KEYS.webchatPort] || DEFAULT_WEBCHAT_PORT
  // The token rides after the #, which a browser keeps to itself.
  console.log(`http://127.0.0.1:${port}/#token=${value}`)
}

async function daemon(argv) {
  const [action, ...rest] = argv
  const commands = daemonCommands(serviceBackend(), {
    stdout: process.stdout,
    stderr: process.stderr,
    env: process.env,
    prefix: APP,
  })
  switch (action) {
    case 'install':
      return commands.install({
        label: APP,
        command: process.execPath,
        args: [join(here, 'main.mjs')],
        env:
          process.env[CONFIG_VARIABLE] === undefined
            ? {}
            : { [CONFIG_VARIABLE]: process.env[CONFIG_VARIABLE] },
        entryArgs: () => config.entryArgs(process.env, home),
        workingDirectory: here,
      })
    case 'uninstall':
      return commands.uninstall(APP)
    case 'status':
      return commands.status(APP)
    case 'restart':
      return commands.restart(APP)
    case 'logs': {
      const { values } = parseArgs({
        args: rest,
        options: { lines: { type: 'string', default: '200' } },
      })
      return commands.logs(APP, Number(values.lines))
    }
    default:
      throw new Error('usage: daemon install|uninstall|status|restart|logs [--lines <n>]')
  }
}

async function run() {
  try {
    config.load(process.env, home)
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nRun: node main.mjs onboard`,
      { cause: error },
    )
  }
  const assistant = await createAssistant({
    env: process.env,
    stateDir: stateDir(process.env),
    skillsDir: join(here, 'skills'),
  })
  await assistant.start()
  console.log(
    `${APP} started (channels: ${assistant.channels.join(', ') || 'none'}, state: ${stateDir(process.env)})`,
  )
}

const [command, ...rest] = process.argv.slice(2)
try {
  if (command === 'onboard') await onboard(rest)
  else if (command === 'token') token()
  else if (command === 'daemon') process.exitCode = await daemon(rest)
  else if (command === '--config' || command === '--profile') {
    config.applyEntryArgs(process.argv.slice(2), process.env)
    await run()
  } else if (command === undefined || command === 'run') await run()
  else throw new Error(`unknown command "${command}" (onboard, token, daemon, run)`)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
