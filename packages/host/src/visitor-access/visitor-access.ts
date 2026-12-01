/* eslint-disable security/detect-non-literal-fs-filename --
 * The one file read and written is the grants path the owner passed, never a value from a request.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname } from 'node:path'

import { replaceFileAtomic } from 'loopzero-sdk/persistence'

import type {
  AccessPolicy,
  AccessPolicyBody,
  AccessRule,
  CloudflareAccessClient,
} from './cloudflare-access.js'
import { VisitorAccessError } from './errors.js'

/** One visitor's time-boxed access, as the grants file keeps it. */
export interface VisitorGrant {
  /** Lower-case. */
  readonly email: string
  readonly note?: string
  /** Epoch milliseconds. */
  readonly grantedAt: number
  /** Epoch milliseconds; the sweeper removes the email from the policy from then on. */
  readonly expiresAt: number
}

export interface GrantVisitorInput {
  readonly email: string
  /** How long the access lasts, in milliseconds. */
  readonly ttlMs: number
  /** A note for the visitor, shown in the invitation and kept with the grant. */
  readonly note?: string
}

export interface GrantedVisitor {
  readonly grant: VisitorGrant
  /** `true` when the email already held a live grant and its expiry moved. */
  readonly renewed: boolean
  /** Text the owner sends the visitor: where to go, until when, the note and the instructions. */
  readonly invitation: string
}

export interface VisitorAccess {
  /** Add the email to the visitor policy (creating and attaching it on first use) and record the expiry. */
  grant(input: GrantVisitorInput): Promise<GrantedVisitor>
  /** Remove the email from the policy and its grant; `false` when neither held it. */
  revoke(email: string): Promise<boolean>
  /** The live grants, soonest expiry first. */
  list(): readonly VisitorGrant[]
  /** Remove every expired grant's email from the policy; resolves with the emails removed. */
  sweepExpired(): Promise<string[]>
}

export interface VisitorAccessOptions {
  readonly client: CloudflareAccessClient
  /** The Access application the visitors get into. */
  readonly appId: string
  /** The JSON file the grants live in. Created with mode 0600 in a 0700 directory. */
  readonly grantsFile: string
  /**
   * The reusable policy this module owns, found by exact name. Default `Visitors (loopzero-managed)`.
   * Email rules are added and removed; any other rule someone adds by hand is kept.
   */
  readonly policyName?: string
  /**
   * The policy's session duration, set when the policy is created. Removing an email does not end a
   * session already open, so this bounds how long access outlives an expiry or revocation.
   * Default `1h`.
   */
  readonly sessionDuration?: string
  /** The address the invitation sends the visitor to, e.g. `https://chat.example.com`. */
  readonly appUrl: string
  /** Extra lines for the invitation, e.g. which sign-in method to choose. */
  readonly instructions?: string
  /** The longest grant accepted. Default 365 days. */
  readonly maxTtlMs?: number
  readonly now?: () => number
}

interface GrantsFile {
  readonly version: 1
  readonly grants: readonly VisitorGrant[]
}

const DEFAULT_POLICY_NAME = 'Visitors (loopzero-managed)'
const DAY_MS = 24 * 60 * 60 * 1000
/** One side of an address: no whitespace, no second `@`, none of the characters RFC 5322 reserves. */
const EMAIL_PART = /^[^\s@<>()[\]\\,;:"]+$/
const MAX_EMAIL_LENGTH = 254
const MAX_NOTE_LENGTH = 500

/** The email an Access `email` rule names, lower-cased, or `undefined` for any other rule. */
function emailOfRule(rule: AccessRule): string | undefined {
  const inner = rule.email
  if (typeof inner !== 'object' || inner === null) return undefined
  const email = (inner as { email?: unknown }).email
  return typeof email === 'string' ? email.toLowerCase() : undefined
}

const emailRule = (email: string): AccessRule => ({ email: { email } })

/** The fields a policy body may carry back: the response-only ones are dropped. */
function policyBody(policy: AccessPolicy, include: readonly AccessRule[]): AccessPolicyBody {
  const {
    id: _id,
    created_at: _created,
    updated_at: _updated,
    app_count: _apps,
    reusable: _reusable,
    ...kept
  } = policy
  return { ...kept, name: policy.name, decision: policy.decision, include }
}

/** `local@domain`, where the domain has a dot with text on both sides of it. */
function isEmailShaped(value: string): boolean {
  const at = value.indexOf('@')
  if (at === -1) return false
  const local = value.slice(0, at)
  const domain = value.slice(at + 1)
  return EMAIL_PART.test(local) && EMAIL_PART.test(domain) && domain.slice(1, -1).includes('.')
}

/** A trimmed, lower-cased email, or `invalid_email`. */
export function normalizeVisitorEmail(email: string): string {
  const value = email.trim().toLowerCase()
  if (value.length > MAX_EMAIL_LENGTH || !isEmailShaped(value)) {
    throw new VisitorAccessError('invalid_email', `"${email}" is not an email address`)
  }
  return value
}

function isGrant(value: unknown): value is VisitorGrant {
  if (typeof value !== 'object' || value === null) return false
  const entry = value as Record<string, unknown>
  return (
    typeof entry.email === 'string' &&
    (entry.note === undefined || typeof entry.note === 'string') &&
    typeof entry.grantedAt === 'number' &&
    typeof entry.expiresAt === 'number'
  )
}

function readGrants(file: string): VisitorGrant[] {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new VisitorAccessError(
      'store_unreadable',
      `${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? 'unknown error'})`,
      { cause: error },
    )
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new VisitorAccessError('store_malformed', `${file} is not JSON`, { cause: error })
  }
  const grants = (parsed as Partial<GrantsFile> | null)?.grants
  if (
    (parsed as Partial<GrantsFile> | null)?.version !== 1 ||
    !Array.isArray(grants) ||
    !grants.every(isGrant)
  ) {
    throw new VisitorAccessError(
      'store_malformed',
      `${file} is not a visitor grants file (expected {"version":1,"grants":[...]})`,
    )
  }
  return grants
}

function invitationText(appUrl: string, grant: VisitorGrant, instructions?: string): string {
  const until = new Date(grant.expiresAt).toISOString().replace(/\.\d{3}Z$/, 'Z')
  return [
    `You have visitor access to ${appUrl} until ${until}.`,
    `Open ${appUrl} and sign in as ${grant.email} when Cloudflare Access asks who you are.`,
    ...(grant.note === undefined ? [] : [`Note: ${grant.note}`]),
    ...(instructions === undefined || instructions.trim() === '' ? [] : [instructions.trim()]),
  ].join('\n')
}

/**
 * Time-boxed visitor access through one Cloudflare Access email policy. Each grant adds an email
 * rule to a reusable allow policy this module owns (created and attached to the application on first
 * use, detached and deleted when its last rule goes), and records the expiry in a local file. The
 * file is written before Cloudflare is changed and restored when the change fails, so no email is in
 * the policy without a recorded expiry. Changes run one at a time and each re-reads the file and the
 * policy, so a grant made by another process or an edit made in the dashboard is kept.
 */
export function createVisitorAccess(options: VisitorAccessOptions): VisitorAccess {
  const { client, appId, grantsFile } = options
  const policyName = options.policyName ?? DEFAULT_POLICY_NAME
  const sessionDuration = options.sessionDuration ?? '1h'
  const maxTtlMs = options.maxTtlMs ?? 365 * DAY_MS
  const now = options.now ?? Date.now
  if (policyName.trim() === '' || policyName.length > 200) {
    throw new VisitorAccessError('invalid_option', 'policyName must be 1 to 200 characters')
  }
  let appUrl: URL
  try {
    appUrl = new URL(options.appUrl)
  } catch (error) {
    throw new VisitorAccessError('invalid_option', `appUrl "${options.appUrl}" is not a URL`, {
      cause: error,
    })
  }
  if (appUrl.protocol !== 'https:') {
    throw new VisitorAccessError('invalid_option', 'appUrl must be an https URL')
  }
  const dir = dirname(grantsFile)
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') chmodSync(dir, 0o700)
  }
  readGrants(grantsFile)

  let queue: Promise<unknown> = Promise.resolve()
  const serially = <R>(work: () => Promise<R>): Promise<R> => {
    const run = queue.then(work)
    queue = run.catch(() => undefined)
    return run
  }
  const save = (grants: readonly VisitorGrant[]) =>
    replaceFileAtomic(grantsFile, `${JSON.stringify({ version: 1, grants }, null, 2)}\n`, {
      mode: 0o600,
    })

  async function findPolicy(): Promise<AccessPolicy | undefined> {
    const named = (await client.listPolicies()).filter((policy) => policy.name === policyName)
    if (named.length > 1) {
      throw new VisitorAccessError(
        'policy_ambiguous',
        `${named.length} Access policies are named "${policyName}"; rename all but one before granting`,
      )
    }
    return named.length === 0 ? undefined : client.getPolicy(named[0].id)
  }

  async function attach(policyId: string): Promise<void> {
    const app = await client.getApplication(appId)
    const attached = app.policies ?? []
    if (attached.some((policy) => policy.id === policyId)) return
    const precedence = Math.max(0, ...attached.map((policy) => policy.precedence ?? 0)) + 1
    await client.updateApplication(appId, {
      ...app,
      policies: [
        ...attached.map((policy) => ({
          id: policy.id,
          ...(policy.precedence === undefined ? {} : { precedence: policy.precedence }),
        })),
        { id: policyId, precedence },
      ],
    })
  }

  async function detach(policyId: string): Promise<void> {
    const app = await client.getApplication(appId)
    const attached = app.policies ?? []
    if (!attached.some((policy) => policy.id === policyId)) return
    await client.updateApplication(appId, {
      ...app,
      policies: attached
        .filter((policy) => policy.id !== policyId)
        .map((policy) => ({
          id: policy.id,
          ...(policy.precedence === undefined ? {} : { precedence: policy.precedence }),
        })),
    })
  }

  /** Add `add` and remove `remove` from the policy's email rules; `true` when the policy changed. */
  async function changePolicy(add: readonly string[], remove: readonly string[]): Promise<boolean> {
    const policy = await findPolicy()
    const current = policy?.include ?? []
    const dropped = new Set(remove)
    const kept = current.filter((rule) => {
      const email = emailOfRule(rule)
      return email === undefined || !dropped.has(email)
    })
    const present = new Set(kept.map(emailOfRule).filter((email) => email !== undefined))
    const include = [...kept, ...add.filter((email) => !present.has(email)).map(emailRule)]
    if (policy === undefined) {
      if (include.length === 0) return false
      const created = await client.createPolicy({
        name: policyName,
        decision: 'allow',
        include,
        session_duration: sessionDuration,
      })
      await attach(created.id)
      return true
    }
    if (include.length === 0) {
      await detach(policy.id)
      await client.deletePolicy(policy.id)
      return true
    }
    // A policy found but not attached (detached by hand, or a failed attach) is attached again.
    await attach(policy.id)
    if (include.length === current.length && kept.length === current.length) return false
    await client.updatePolicy(policy.id, policyBody(policy, include))
    return true
  }

  /** Save `next`, run `change`, and put the previous grants back when the change fails. */
  async function withGrants<R>(
    next: readonly VisitorGrant[],
    previous: readonly VisitorGrant[],
    change: () => Promise<R>,
  ): Promise<R> {
    await save(next)
    try {
      return await change()
    } catch (error) {
      await save(previous)
      throw error
    }
  }

  return {
    grant(input) {
      return serially(async () => {
        const email = normalizeVisitorEmail(input.email)
        if (!Number.isSafeInteger(input.ttlMs) || input.ttlMs <= 0 || input.ttlMs > maxTtlMs) {
          throw new VisitorAccessError(
            'invalid_duration',
            `the access must last between 1 ms and ${maxTtlMs} ms, got ${input.ttlMs}`,
          )
        }
        const note = input.note?.replace(/\s+/g, ' ').trim()
        if (note !== undefined && note.length > MAX_NOTE_LENGTH) {
          throw new VisitorAccessError(
            'invalid_option',
            `the note must be at most ${MAX_NOTE_LENGTH} characters`,
          )
        }
        const at = now()
        const previous = readGrants(grantsFile)
        const held = previous.find((grant) => grant.email === email && grant.expiresAt > at)
        const grant: VisitorGrant = {
          email,
          ...(note === undefined || note === '' ? {} : { note }),
          grantedAt: at,
          expiresAt: at + input.ttlMs,
        }
        const next = [...previous.filter((entry) => entry.email !== email), grant]
        await withGrants(next, previous, () => changePolicy([email], []))
        return {
          grant,
          renewed: held !== undefined,
          invitation: invitationText(
            appUrl.toString().replace(/\/$/, ''),
            grant,
            options.instructions,
          ),
        }
      })
    },
    revoke(email) {
      return serially(async () => {
        const target = normalizeVisitorEmail(email)
        const previous = readGrants(grantsFile)
        const changed = await changePolicy([], [target])
        const kept = previous.filter((grant) => grant.email !== target)
        if (kept.length !== previous.length) await save(kept)
        return changed || kept.length !== previous.length
      })
    },
    list() {
      const at = now()
      return readGrants(grantsFile)
        .filter((grant) => grant.expiresAt > at)
        .sort((a, b) => a.expiresAt - b.expiresAt)
    },
    sweepExpired() {
      return serially(async () => {
        const at = now()
        const grants = readGrants(grantsFile)
        const expired = grants.filter((grant) => grant.expiresAt <= at).map((grant) => grant.email)
        if (expired.length === 0) return []
        await changePolicy([], expired)
        await save(grants.filter((grant) => grant.expiresAt > at))
        return expired
      })
    },
  }
}

export interface VisitorExpirySweeper {
  /** Stop sweeping; resolves once a sweep in progress has finished. */
  stop(): Promise<void>
}

export interface VisitorExpirySweeperOptions {
  /** Default 60 000 ms. */
  readonly intervalMs?: number
  /** Called with each sweep's removed emails, when there were any. */
  readonly onRevoked?: (emails: readonly string[]) => void
  /** Called when a sweep fails; the next tick tries again. */
  readonly onError: (error: unknown) => void
}

/**
 * Run `access.sweepExpired()` now and every `intervalMs`, one sweep at a time. A failed sweep is
 * handed to `onError` and retried on the next tick, so an expired email stays recorded until
 * Cloudflare has really dropped it.
 */
export function startVisitorExpirySweeper(
  access: Pick<VisitorAccess, 'sweepExpired'>,
  options: VisitorExpirySweeperOptions,
): VisitorExpirySweeper {
  const intervalMs = options.intervalMs ?? 60_000
  if (!Number.isSafeInteger(intervalMs) || intervalMs <= 0) {
    throw new VisitorAccessError('invalid_option', 'intervalMs must be a positive integer')
  }
  let running: Promise<void> | undefined
  const tick = () => {
    if (running !== undefined) return
    running = access
      .sweepExpired()
      .then(
        (emails) => {
          if (emails.length > 0) options.onRevoked?.(emails)
        },
        (error: unknown) => {
          options.onError(error)
        },
      )
      .finally(() => {
        running = undefined
      })
  }
  tick()
  const timer = setInterval(tick, intervalMs)
  timer.unref()
  return {
    async stop() {
      clearInterval(timer)
      await running
    },
  }
}
