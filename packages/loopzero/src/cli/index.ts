import cac from 'cac'

import { VALID_TARGETS } from '../adapters/types.js'

import type { FeedbackCommandOptions } from './commands/feedback.js'
import type { TracesCommandOptions } from './commands/traces.js'
import { useToolchain } from './require-toolchain.js'
import { cliVersion } from './version.js'

interface CliOptions {
  port?: string | number
  target?: string
  upgradeReadiness?: string | number
  json?: boolean
  allowWarnings?: boolean
  force?: boolean
  dryRun?: boolean
  crons?: boolean
  daemons?: boolean
}

const cli = cac('loopzero')

/**
 * The `--target` help, built from the list `build` validates against. A hand-written list named three
 * of the nine targets, so the help read as if the other six were unsupported (getloopscale/loopzero#165).
 */
const TARGET_HELP = `Deploy target (${VALID_TARGETS.join(', ')})`

/** An option's value as it was typed. The parser makes a number of one that looks like it. */
function rawOption(name: string): string | undefined {
  const index = process.argv.findIndex((arg) => arg === name || arg.startsWith(`${name}=`))
  const arg = process.argv.at(index)
  if (index === -1 || arg === undefined) return undefined
  return arg === name ? process.argv.at(index + 1) : arg.slice(name.length + 1)
}

cli
  .command('dev', 'Start development server')
  .option('--port <port>', 'Port number')
  .option('--crons', 'Schedule the crons in dev too (off by default)')
  .option('--no-daemons', 'Do not run the daemons in dev (on by default)')
  .action(async (options: CliOptions) => {
    try {
      await useToolchain()
      const { devCommand } = await import('./commands/dev.js')
      await devCommand({
        port: options.port ? Number(options.port) : undefined,
        crons: options.crons === true,
        daemons: options.daemons !== false,
      })
    } catch (err) {
      console.error(`\n  ✗ ${err instanceof Error ? err.message : String(err)}\n`)
      process.exit(1)
    }
  })

cli
  .command('build', 'Build for production')
  .option('--target <target>', TARGET_HELP)
  .action(async (options: CliOptions) => {
    try {
      await useToolchain()
      const { buildCommand } = await import('./commands/build.js')
      await buildCommand({ target: options.target })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command('start', 'Start production server')
  .option('--port <port>', 'Port number')
  .action(async (options: CliOptions) => {
    try {
      await useToolchain(['tsx'])
      const { startCommand } = await import('./commands/start/index.js')
      await startCommand({ port: options.port ? Number(options.port) : undefined })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command('preview', 'Build for production, then serve it — one step (B-030)')
  .option('--port <port>', 'Port number')
  .option('--target <target>', TARGET_HELP)
  .action(async (options: CliOptions) => {
    try {
      await useToolchain()
      const { previewCommand } = await import('./commands/preview.js')
      await previewCommand({
        port: options.port ? Number(options.port) : undefined,
        target: options.target,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command(
    'generate <type> <name> [...fields]',
    'Scaffold a route, action, page, ws, controller, agent, toolbox, workflow, eval, sandbox, schedule, memory, or resource (resource accepts field:type args)',
  )
  .action(async (type: string, name: string, fields: string[]) => {
    try {
      const { generateCommand } = await import('./commands/generate.js')
      await generateCommand(type, name, fields.length > 0 ? fields : undefined)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command(
    'agent <name> [message]',
    'Run an agent in the terminal (stream + tool calls + approval)',
  )
  .action(async (name: string, message: string | undefined) => {
    try {
      await useToolchain()
      const { agentCommand } = await import('./commands/agent.js')
      const { sawError } = await agentCommand(name, message)
      // The run ended with an error chunk (already rendered) — exit non-zero so `$?` / CI reflects it.
      if (sawError) process.exit(1)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command('agent sessions gc', 'Collect old transcripts for this project (dry run unless --apply)')
  .option('--apply', 'Actually delete. Without it the command prints the plan and changes nothing.')
  .option('--json', 'Print the report as one JSON line')
  .option('--keep-last <n>', 'Newest N sessions always survive (floor 1)', { default: 10 })
  .option('--max-age-days <n>', 'Only sessions older than this may go (floor 1)', { default: 30 })
  .action(
    async (options: {
      apply?: boolean
      json?: boolean
      keepLast?: number
      maxAgeDays?: number
    }) => {
      try {
        const { sessionsGcCommand } = await import('./commands/sessions-gc.js')
        const { lines, failed } = await sessionsGcCommand({
          apply: options.apply,
          json: options.json === true,
          keepLast: Number(options.keepLast),
          maxAgeDays: Number(options.maxAgeDays),
        })
        for (const line of lines) console.log(line)
        // A partial failure exits non-zero: the collector is fail-open per candidate, and an operator
        // scripting this needs `$?` to reflect that something did not go.
        if (failed > 0) process.exit(1)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`\n  ✗ ${msg}\n`)
        process.exit(1)
      }
    },
  )

cli
  .command('feedback <agent>', 'List what people and scorers said about the runs of a running app')
  .option('--url <url>', 'Where the app answers', { default: 'http://localhost:3000' })
  .option('--trace <id>', 'Only one run, by its trace id')
  .option('--limit <n>', 'How many to list, the latest first')
  .option('--header <header>', 'A "Name: value" header, to pass the policy of the agent')
  .option('--json', 'Print the feedback as one JSON line')
  .action(async (agent: string, options: Omit<FeedbackCommandOptions, 'agent'>) => {
    try {
      const { feedbackCommand } = await import('./commands/feedback.js')
      // The parser turns digits into a number, and a trace id can be all digits.
      const trace = rawOption('--trace')
      const lines = await feedbackCommand({
        ...options,
        agent,
        ...(trace === undefined ? {} : { trace }),
      })
      for (const line of lines) console.log(line)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command(
    'traces <action> <agent> [trace]',
    'List the stored runs of an agent, or show one by its trace id',
  )
  .option('--url <url>', 'Where the app answers', { default: 'http://localhost:3000' })
  .option('--limit <n>', 'How many to list, the latest first')
  .option('--session <id>', 'Only the runs of one session')
  .option('--status <status>', 'Only the runs that ended "ok" or "error"')
  .option('--header <header>', 'A "Name: value" header, to pass the policy of the agent')
  .option('--json', 'Print the result as one JSON line')
  .action(
    async (
      action: string,
      agent: string,
      trace: string | number | undefined,
      options: Omit<TracesCommandOptions, 'agent' | 'action' | 'trace'>,
    ) => {
      try {
        if (action !== 'list' && action !== 'show') {
          throw new Error(`loopzero traces takes "list" or "show", got "${action}"`)
        }
        const { tracesCommand } = await import('./commands/traces.js')
        const lines = await tracesCommand({
          ...options,
          action,
          agent,
          ...(trace === undefined ? {} : { trace: String(trace) }),
        })
        for (const line of lines) console.log(line)
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error(`\n  ✗ ${msg}\n`)
        process.exit(1)
      }
    },
  )

cli
  .command('mcp <agent>', 'Serve an agent as an MCP server over stdio (for desktop MCP clients)')
  .action(async (agent: string) => {
    try {
      const { mcpCommand } = await import('./commands/mcp.js')
      await mcpCommand(agent)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli.command('routes', 'List all routes, actions, and WebSocket endpoints').action(async () => {
  try {
    const { routesCommand } = await import('./commands/routes.js')
    await routesCommand()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    console.error(`\n  ✗ ${msg}\n`)
    process.exit(1)
  }
})

cli
  .command('check', 'Write the generated types, then run typecheck + scan + (optional) eslint')
  .option(
    '--upgrade-readiness <version>',
    'Scan source for anticipated breakage under a future LoopZero version (currently supports 0.3)',
  )
  .option('--json', 'Emit machine-readable JSON (only with --upgrade-readiness)')
  .option(
    '--allow-warnings',
    'Do not fail the build when violations are present (only with --upgrade-readiness)',
  )
  .action(async (options: CliOptions) => {
    // cac may coerce `0.3` to a JS number — normalize before comparing.
    const targetRaw = options.upgradeReadiness
    if (targetRaw !== undefined) {
      const target = String(targetRaw)
      if (target !== '0.3') {
        console.error(`\n  ✗ --upgrade-readiness: only '0.3' is supported (got '${target}')\n`)
        process.exit(1)
      }
      const { upgradeReadinessCommand } = await import('./commands/upgrade-readiness.js')
      await upgradeReadinessCommand({
        json: Boolean(options.json),
        allowWarnings: Boolean(options.allowWarnings),
      })
      return
    }
    const { checkCommand } = await import('./commands/check.js')
    await checkCommand()
  })

cli
  .command(
    'types',
    'Write the generated declarations under node_modules/.loopzero/ (no dev server or build)',
  )
  .action(async () => {
    const { typesCommand } = await import('./commands/types.js')
    process.exit(await typesCommand({ cwd: process.cwd() }))
  })

cli
  .command('add <package>', 'Install a known LoopZero adapter or plugin (whitelist-only)')
  .action(async (pkg: string) => {
    const { addCommand } = await import('./commands/add.js')
    await addCommand(pkg)
  })

cli.command('info', 'Print environment info (runtime, config, routes)').action(async () => {
  const { infoCommand } = await import('./commands/info.js')
  await infoCommand()
})

// M84 — `loopzero doctor`. `info` answers "does my project parse?"; this answers "what will this
// installation DO?" — which credential, which MCP servers, which subagents. The exit code is a
// contract, so `loopzero doctor && deploy` means what it reads like, and `process.exitCode` is set
// rather than `process.exit()` called: the latter truncates stdout that is still flushing.
cli
  .command('doctor', 'Report the RESOLVED state of this installation (never prints a secret)')
  .action(async () => {
    const { doctorCommand } = await import('./commands/doctor.js')
    process.exitCode = await doctorCommand()
  })

cli
  .command(
    'openapi',
    'Generate <distDir>/openapi.json from route schemas (opt-in via config.openapi)',
  )
  .option('--dry-run', 'Print the document to stdout without writing to disk (EC-3)')
  .action(async (options: CliOptions) => {
    try {
      const { openapiCommand } = await import('./commands/openapi.js')
      await openapiCommand({ dryRun: Boolean(options.dryRun) })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command(
    'migrate <kind>',
    'Run a one-shot convention migration. Supported: layout (state out of the project, build into node_modules/.loopzero; dry run unless --apply), router (G6 dotted→nested), services-json-v1-to-v2 (Plan v1.2 T2.3)',
  )
  .option('--dry-run', 'Print the migration plan but do not touch the filesystem')
  .option(
    '--apply',
    'layout: perform the moves; without it the plan is printed and nothing changes',
  )
  .option('--force', 'Skip the dev-server port pre-flight check (CI / non-TTY)')
  .option('--name <slug>', 'Explicit project name (DNS-1123). Services-json migrate only.')
  .action(async (kind: string, options: CliOptions & { name?: string; apply?: boolean }) => {
    try {
      if (kind === 'layout') {
        // Loading the config applies `state.dir` (unless LOOPZERO_STATE_DIR is set) and reads distDir.
        const { loadConfig } = await import('../config/load-config.js')
        const { distDir } = await loadConfig(process.cwd())
        const { defaultResolveSdkVersion } =
          await import('./commands/start/assert-sdk-compatible.js')
        const { layoutSdkRefusal } = await import('./commands/migrate/layout-sdk-floor.js')
        // Checked before the migration loads: it imports what only loopzero-sdk 0.15 exports.
        const refusal = layoutSdkRefusal(defaultResolveSdkVersion())
        if (refusal !== undefined) {
          console.error(refusal)
          process.exitCode = 1
          return
        }
        const { migrateLayoutCommand } = await import('./commands/migrate/layout.js')
        process.exitCode = migrateLayoutCommand({
          projectRoot: process.cwd(),
          apply: Boolean(options.apply),
          distDir,
          print: (line) => {
            console.log(line)
          },
        })
        return
      }
      if (kind === 'router') {
        const { routerMigrateCommand } = await import('./commands/migrate/router.js')
        await routerMigrateCommand({
          dryRun: Boolean(options.dryRun),
          force: Boolean(options.force),
        })
        return
      }
      if (kind === 'services-json-v1-to-v2' || kind === 'services-json') {
        const { servicesJsonMigrateCommand } = await import('./commands/migrate/services-json.js')
        await servicesJsonMigrateCommand({
          dryRun: Boolean(options.dryRun),
          name: options.name,
        })
        return
      }
      console.error(
        `\n  ✗ Unknown migration kind: ${kind}. Supported: layout, router, services-json-v1-to-v2\n`,
      )
      process.exit(1)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command(
    'auth <action> [provider]',
    'Subscription sign-in: login <provider> (openai), status, logout. Never prints a token',
  )
  .option('--force', 'login: replace a credential already in the store')
  .action(async (action: string, provider: string | undefined, options: CliOptions) => {
    try {
      // Loads `auth.dir` from loopzero.config.ts into LOOPZERO_AUTH_HOME unless the environment set it.
      const { loadConfig } = await import('../config/load-config.js')
      await loadConfig(process.cwd())
      const auth = await import('./commands/auth.js')
      const print = (line: string): void => {
        console.log(line)
      }
      if (action === 'login') {
        if (provider === undefined) {
          throw new auth.UnknownAuthProviderError('', Object.keys(auth.AUTH_LOGIN_PROVIDERS))
        }
        await auth.authLoginCommand({ provider, force: Boolean(options.force), print })
        return
      }
      if (action === 'status') {
        process.exitCode = auth.authStatusCommand({ print })
        return
      }
      if (action === 'logout') {
        auth.authLogoutCommand({ print })
        return
      }
      throw new Error(`Unknown auth action: ${action}. Supported: login <provider>, status, logout`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command('docker', 'Generate Dockerfile for production')
  .option('--force', 'Overwrite existing Dockerfile')
  .action(async (options: CliOptions) => {
    try {
      const { dockerCommand } = await import('./commands/docker.js')
      await dockerCommand({ force: options.force })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli
  .command(
    'db <action>',
    'Database commands: generate (write SQL migration files), migrate (apply them), push (diff the schema into the database, no files), seed, studio, check, reset (needs --force)',
  )
  .option('--force', 'Confirm a destructive db action (reset)')
  .option('--host <host>', 'Host for db studio')
  .option('--port <port>', 'Port for db studio')
  .action(async (action: string, options: { force?: boolean; host?: string; port?: string }) => {
    try {
      const { dbCommandCli } = await import('./commands/db.js')
      const port = options.port === undefined ? undefined : Number(options.port)
      if (port !== undefined && !Number.isInteger(port)) throw new Error('--port must be a number')
      await dbCommandCli(action, {
        force: options.force,
        host: options.host,
        port,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error(`\n  ✗ ${msg}\n`)
      process.exit(1)
    }
  })

cli.help()
cli.version(cliVersion())

// cac runs nothing and exits 0 for a command it does not know, so `loopzero auth login`, an old
// hint, looked like it had worked (getloopscale/loopzero#63).
cli.on('command:*', () => {
  console.error(
    `\n  ✗ Unknown command "${cli.args.join(' ')}". Run \`loopzero --help\` for the commands.\n`,
  )
  process.exit(1)
})

export function main(): void {
  cli.parse()
}

// Auto-execute when run as script
main()
