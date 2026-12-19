/**
 * The ChatGPT login the live jobs run on, kept in the `CHATGPT_AUTH_JSON` organization secret.
 *
 *   node .github/actions/chatgpt-login/login.mjs renew <dir>     (the scheduled `chatgpt-ci-login` workflow)
 *   node .github/actions/chatgpt-login/login.mjs renew <dir> --force   (renew now, to prove the write-back)
 *   node .github/actions/chatgpt-login/login.mjs for-job <dir>   (every live job, before its tests)
 *
 * `<dir>` holds `auth.json`, the file `loopzero auth login openai` writes under `LOOPZERO_AUTH_HOME`.
 *
 * The refresh token is single use: renewing it invalidates the copy every other holder has. The live
 * jobs run in parallel shards, so if any of them could renew, one would win and the rest would be
 * left holding a dead token, and so would the secret. So exactly one writer renews, on a schedule
 * and in a concurrency group, and every job gets the login WITHOUT its refresh token. A job then can
 * never renew; past its access token's end it fails with `oauth_refresh_token_missing` instead.
 *
 * The access token lasts 240 hours (measured 2026-12-19). The renewer runs daily and renews once
 * fewer than `RENEW_WITHIN_MS` are left, so a job finding less than `JOB_MIN_LEFT_MS` means the
 * renewer has stopped, and the job says so rather than failing later on an opaque 401.
 *
 * Nothing here prints a token: only expiry times and whether a renewal happened.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { ensureFreshCredential, readStoredOAuth, writeCredential } from 'loopzero-sdk/auth'

const DAY_MS = 24 * 60 * 60 * 1000

/** Renew once the access token has less than this left: five daily runs of slack before it ends. */
export const RENEW_WITHIN_MS = 5 * DAY_MS

/** A live job refuses a login with less than this left: the renewer would have renewed it days ago. */
export const JOB_MIN_LEFT_MS = 1 * DAY_MS

export const RENEWER_WORKFLOW = '.github/workflows/chatgpt-ci-login.yml'

/** The store `loopzero auth login` writes, rooted at `dir` through `LOOPZERO_AUTH_HOME`. */
function storeAt(dir) {
  return {
    config: {
      home: dir,
      dirName: '.loopzero',
      fileName: 'auth.json',
      homeEnvVar: 'LOOPZERO_AUTH_HOME',
    },
    env: { LOOPZERO_AUTH_HOME: dir },
  }
}

function readLogin(dir) {
  const { config, env } = storeAt(dir)
  const stored = readStoredOAuth(config, env)
  if (stored === undefined) {
    throw new Error(`no ChatGPT login is stored at ${join(dir, 'auth.json')}`)
  }
  return stored
}

function hoursLeft(expires, now) {
  return ((expires - now) / 3_600_000).toFixed(1)
}

/**
 * Renew the login in `dir` when its access token ends within `RENEW_WITHIN_MS`, and leave it alone
 * otherwise. Throws when the renewed token still ends that soon, so a provider that shortened its
 * tokens is caught by the renewer, not by the jobs.
 *
 * @param {string} dir
 * @param {{ oauth: import('loopzero-sdk/auth').OAuthProviderConfig, fetch: typeof fetch, now: number, force?: boolean }} deps
 * @returns {Promise<{ renewed: boolean, expires: number }>}
 */
export async function renewLogin(dir, deps) {
  const stored = readLogin(dir)
  if (deps.force !== true && stored.expires - deps.now > RENEW_WITHIN_MS) {
    return { renewed: false, expires: stored.expires }
  }
  const { config, env } = storeAt(dir)
  const fresh = await ensureFreshCredential(
    {
      kind: 'oauth',
      provider: stored.provider,
      apiKey: stored.access,
      source: 'chatgpt-ci-login',
      inferred: false,
      expiresAt: stored.expires,
    },
    // `rejectedAccess` forces the renewal: the token is still valid, just too close to its end.
    { config: deps.oauth, store: config, env, rejectedAccess: stored.access },
    { fetch: deps.fetch, now: () => deps.now },
  )
  const expires = fresh.expiresAt ?? 0
  if (expires - deps.now <= RENEW_WITHIN_MS) {
    throw new Error(
      `the renewed ChatGPT login ends in ${hoursLeft(expires, deps.now)} h, within the ${RENEW_WITHIN_MS / DAY_MS}-day renewal window`,
    )
  }
  return { renewed: true, expires }
}

/**
 * Rewrite the login in `dir` for one live job: the access token and account only, never the refresh
 * token. Throws when the access token ends within `JOB_MIN_LEFT_MS`.
 *
 * @param {string} dir
 * @param {number} now
 * @returns {{ expires: number }}
 */
export function loginForJob(dir, now) {
  const stored = readLogin(dir)
  if (stored.expires - now < JOB_MIN_LEFT_MS) {
    throw new Error(
      `the ChatGPT login ends in ${hoursLeft(stored.expires, now)} h; ${RENEWER_WORKFLOW} renews it when ${RENEW_WITHIN_MS / DAY_MS} days are left, so it has not run`,
    )
  }
  const { config, env } = storeAt(dir)
  writeCredential(
    {
      type: 'oauth',
      provider: stored.provider,
      access: stored.access,
      expires: stored.expires,
      ...(stored.account_id !== undefined ? { account_id: stored.account_id } : {}),
    },
    config,
    env,
  )
  return { expires: stored.expires }
}

/**
 * The Codex OAuth client the login was made with, from this workspace's own `loopzero-agents`
 * build. Imported by path because the repository root does not depend on `loopzero-agents`, and its
 * `./auth` subpath resolves only for `import`, which no other package here can do on its behalf.
 */
async function codexOAuth() {
  const url = new URL('../../../packages/agents/dist/auth.js', import.meta.url)
  const { CODEX_PROVIDER } = await import(url.href)
  return CODEX_PROVIDER.oauth
}

async function main(argv) {
  const [command, dir, flag] = argv
  const force = flag === '--force'
  if (
    dir === undefined ||
    (command !== 'renew' && command !== 'for-job') ||
    (flag !== undefined && !force)
  ) {
    throw new Error('usage: login.mjs renew <dir> [--force] | for-job <dir>')
  }
  const now = Date.now()
  if (command === 'for-job') {
    const { expires } = loginForJob(dir, now)
    console.log(
      `ChatGPT login ready for this job, without its refresh token; ends ${new Date(expires).toISOString()}`,
    )
    return
  }
  const { renewed, expires } = await renewLogin(dir, {
    oauth: await codexOAuth(),
    fetch,
    now,
    force,
  })
  console.log(
    `${renewed ? 'renewed' : 'not due'}: ChatGPT login ends ${new Date(expires).toISOString()}`,
  )
  if (process.env.GITHUB_OUTPUT !== undefined) {
    appendFileSync(process.env.GITHUB_OUTPUT, `renewed=${renewed}\n`)
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`chatgpt-ci-login: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
