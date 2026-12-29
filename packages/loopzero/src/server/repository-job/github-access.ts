import type { CredentialRequest } from 'loopzero-sdk/sandbox'
import { z } from 'zod'

/** The one place a job may write to. */
export interface PullRequestTarget {
  /** `owner/name`. */
  readonly repository: string
  readonly branch: string
}

const REPOSITORY = /^[a-z\d-]+\/(?!\.{1,2}$)[\w.-]+$/i

/** `owner/name` from what a person or a model writes for a repository on GitHub. */
export function repositoryOf(text: string): string | undefined {
  const name = text
    .trim()
    .replace(/^(https:\/\/)?github\.com\//i, '')
    .replace(/(\.git)?\/?$/, '')
  return REPOSITORY.test(name) ? name : undefined
}

const pullSchema = z.object({
  state: z.literal('open'),
  head: z.object({ ref: z.string(), repo: z.object({ full_name: z.string() }) }),
})

/**
 * The branch of a pull request, as GitHub describes it, that a job may go on with: open, from this
 * repository, on a branch these jobs made. The branch of a person is never pushed to.
 */
export function branchToContinue(
  pull: unknown,
  repository: string,
  branchPrefix: string,
): string | undefined {
  const { data } = pullSchema.safeParse(pull)
  if (data?.head.repo.full_name.toLowerCase() !== repository.toLowerCase()) return undefined
  const { ref } = data.head
  const ours = ref.startsWith(branchPrefix) && /^[\da-f]{8}$/.test(ref.slice(branchPrefix.length))
  return ours ? ref : undefined
}

/** Lets git read the repository, and push to the branch of the job only. */
export const mayUseGit =
  ({ repository, branch }: PullRequestTarget) =>
  ({ method, path, bodyStart }: CredentialRequest): boolean => {
    const git = `/${repository}.git`
    if (method === 'GET') {
      return ['git-upload-pack', 'git-receive-pack'].some(
        (service) => path === `${git}/info/refs?service=${service}`,
      )
    }
    if (method !== 'POST') return false
    if (path === `${git}/git-upload-pack`) return true
    if (path !== `${git}/git-receive-pack`) return false
    return refsPushed(bodyStart)?.every((ref) => ref === `refs/heads/${branch}`) === true
  }

/** Lets the job read the repository, and open a pull request from its own branch. */
export const mayUseApi =
  ({ repository, branch }: PullRequestTarget) =>
  ({ method, path, bodyStart }: CredentialRequest): boolean => {
    const repo = `/repos/${repository}`
    if (method === 'GET') {
      return (path === repo || path.startsWith(`${repo}/`)) && !/\.\.|%|\\/.test(path)
    }
    if (method !== 'POST' || path !== `${repo}/pulls`) return false
    try {
      return (JSON.parse(bodyStart.toString()) as { head?: unknown }).head === branch
    } catch {
      return false
    }
  }

const OBJECT_ID = /^(?:[\da-f]{40}|[\da-f]{64})$/

/**
 * The refs a push changes: the lines git sends before the objects, each with its own length in front,
 * up to an empty one. `undefined` when they do not end inside `start`, or hold anything else.
 */
export function refsPushed(start: Buffer): string[] | undefined {
  const refs: string[] = []
  for (let at = 0; ; ) {
    const length = start.toString('latin1', at, at + 4)
    if (length === '0000') return refs
    const size = /^[\da-f]{4}$/.test(length) ? Number.parseInt(length, 16) : 0
    if (size <= 4 || at + size > start.length) return undefined
    // `<old id> <new id> <ref>`, and in the first line a NUL and what the client can do.
    const [command = ''] = start.toString('utf8', at + 4, at + size).split('\0', 1)
    const [from = '', to = '', ref = '', ...more] = command.replace(/\n$/, '').split(' ')
    const wellFormed = OBJECT_ID.test(from) && OBJECT_ID.test(to) && /^\S+$/.test(ref)
    if (!wellFormed || more.length > 0) return undefined
    refs.push(ref)
    at += size
  }
}
