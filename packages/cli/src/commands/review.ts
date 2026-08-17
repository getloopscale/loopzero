import process from 'node:process'
import { execFileSync } from 'node:child_process'
import type { ExecReview } from '../runtime/index.js'
import type { Shutdown } from '@getloopscale/loopzero-agents/commands'

export async function reviewCommand(args: ExecReview, shutdown: Shutdown): Promise<void> {
  const approvalRequested = args.overrides.some((o) => o.startsWith('approval_policy'))
  if (approvalRequested) {
    process.stderr.write(
      'ERROR: `-a/--approval` does not apply to `review` mode: the reviewer receives no write tool ' +
        '(`apply_patch`/`edit_file`), so there is no action to approve. Remove the flag.\n',
    )
    process.exit(2)
  }

  const { runReview } = await import('@loopcode/agent/review')
  const { createReviewAgent } = await import('@loopcode/agent/review')
  const { resolveCredentialForModel } = await import('@loopcode/agent/auth')
  const { resolveEffectiveConfig } = await import('@loopcode/agent/config')
  const { homedir } = await import('node:os')
  const execCfg = resolveEffectiveConfig({ cwd: process.cwd(), cli: args.overrides })
  const { parseHooks, buildHookHandlers, loadApprovedHooks } =
    await import('@loopcode/agent/hooks')
  const { resolveTrustPosture } = await import('@loopcode/agent/config')
  const hookSpecs = parseHooks(execCfg.hooks)
  const surfaceHooks = buildHookHandlers(hookSpecs, {
    trusted: resolveTrustPosture(process.cwd()).allows.hooks,
    approved: new Set([...loadApprovedHooks(process.cwd()).keys()]),
  })

  try {
    const result = await runReview(args.target, {
      git: (a) => {
        try {
          return {
            ok: true,
            stdout: execFileSync('git', a, { encoding: 'utf8', timeout: 10_000 }),
          }
        } catch {
          return { ok: false, stdout: '' }
        }
      },
      createAgent: createReviewAgent({
        config: execCfg,
        cwd: process.cwd(),
        resolveCredential: async (model) =>
          (await resolveCredentialForModel(model, { env: process.env, home: homedir() })).apiKey,
        hooks: surfaceHooks,
        // Named for the framework's watchdog, which reports WHICH cleanup hung. Wrapped rather than
        // passed by reference: `register` is a method, and handing it over bare unbinds `this`.
        registerCleanup: (fn) => {
          shutdown.register({ name: 'discard-review', run: fn })
        },
      }),
    })
    if (args.json) {
      process.stdout.write(`${JSON.stringify({ type: 'review.completed', ...result.output })}\n`)
    } else {
      process.stdout.write(`${result.rendered}\n`)
    }
    process.stderr.write(
      `[exec] review findings=${result.output.findings.length} verdict=${result.output.overall_correctness}\n`,
    )
    process.exit(0) 
  } catch (err) {
    process.stderr.write(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`)
    process.exit(1)
  }
}
