import { afterAll, describe, expect, it } from 'vitest'

import { chatProcesses, requireLiveModel } from './support/chat-process.js'

/**
 * OC-141 and OC-156 against a real model and the real GitHub and Hugging Face APIs: an owner asks,
 * in a direct message, for a value only the API can give, and the reply has to carry it. The test
 * reads the same value from the API itself, so a model answering from memory fails. The chat
 * platform is a stand-in for Telegram. No token is passed: both APIs answer these reads
 * anonymously. Runs only with LOOPCLAW_LIVE=1, LOOPCLAW_MODEL and a key.
 */
const LIVE = process.env.LOOPCLAW_LIVE === '1'
/** A busy public repository, so its newest commit is not something a model could have memorized. */
const GITHUB_REPO = 'nodejs/node'
/** A public model whose repository head is a 40-character hash no model can produce from memory. */
const HUB_MODEL = 'openai-community/gpt2'
const processes = chatProcesses('hub')
afterAll(() => processes.cleanup())

async function json(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { 'user-agent': 'loopclaw-live-test' } })
  if (!response.ok) throw new Error(`${url} answered ${String(response.status)}`)
  return response.json()
}

/** The short hashes of the newest commits on the default branch, newest first. */
async function newestCommits(): Promise<string[]> {
  const commits = (await json(`https://api.github.com/repos/${GITHUB_REPO}/commits?per_page=5`)) as { sha: string }[]
  return commits.map((commit) => commit.sha.slice(0, 7))
}

describe.skipIf(!LIVE)('GitHub and Hugging Face tools against a real model and the real APIs (OC-141, OC-156)', () => {
  it('an owner gets the newest commit of a busy repository through github_commits', { timeout: 300_000, retry: 2 }, async () => {
    requireLiveModel()
    const before = await newestCommits()
    const [reply] = await processes.chat({
      sender: 'live-github',
      texts: [
        `Use your GitHub tools to look up the newest commit on the default branch of ${GITHUB_REPO}. Reply with the first 7 characters of its SHA and nothing else.`,
      ],
      env: { LOOPCLAW_GITHUB: 'on' },
    })
    const after = await newestCommits()
    const known = new Set([...before, ...after])
    const quoted = (reply ?? '').match(/\b[0-9a-f]{7,40}\b/g) ?? []
    expect(quoted.some((hash) => known.has(hash.slice(0, 7))), `reply: ${reply ?? ''}`).toBe(true)
  })

  it('an owner gets the head revision of a Hub model through huggingface_read', { timeout: 300_000, retry: 2 }, async () => {
    requireLiveModel()
    const info = (await json(`https://huggingface.co/api/models/${HUB_MODEL}`)) as { sha: string }
    const [reply] = await processes.chat({
      sender: 'live-huggingface',
      texts: [
        `Use your Hugging Face tools to read the model ${HUB_MODEL}. Reply with the first 10 characters of its sha (the commit hash of its head revision) and nothing else.`,
      ],
      env: { LOOPCLAW_HUGGINGFACE: 'on' },
    })
    expect(reply ?? '', `reply: ${reply ?? ''}`).toContain(info.sha.slice(0, 10))
  })
})
