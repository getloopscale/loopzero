// OC-64, OC-141, OC-156, OC-157: video and music generation, the GitHub and Hugging Face tools and
// xAI code execution on an owner's chat.
import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { MessageEvent } from 'loopzero-gateway'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { LoopClawConfigError } from '../src/control-plane/errors.js'
import { processSecrets } from '../src/secrets.js'
import { chatSessions } from '../src/sessions/chat-sessions.js'
import { hubSecrets, readHubSettings } from '../src/tools/hub-tools.js'
import { mediaSecrets, readMediaSettings } from '../src/tools/media-generation.js'
import { readXaiCodeExecutionSettings, xaiCodeExecutionSecrets, xaiCodeExecutionTools } from '../src/tools/xai-code-execution.js'
import { messageEvent } from './fakes.js'
import { advertisedTools, startModelStub } from './model-stub.js'

const servers: Server[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve))
})

const dir = (name: string): string => mkdtempSync(join(tmpdir(), `loopclaw-media-${name}-`))
/** The first bytes of an MP4 file: a box size, then `ftyp`, which is all the SDK's sniffer reads. */
const MP4 = Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31])

/** OpenRouter's `/videos` job API on loopback: one job, completed on its first status read. */
async function videoEndpoint(): Promise<{ url: string; requests: { method: string; path: string; authorization: string | undefined }[] }> {
  const requests: { method: string; path: string; authorization: string | undefined }[] = []
  const server = createServer((request, response) => {
    request.resume()
    request.on('end', () => {
      const path = request.url ?? ''
      requests.push({ method: request.method ?? '', path, authorization: request.headers.authorization })
      if (request.method === 'POST' && path.endsWith('/videos')) {
        return void response.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'job-1', status: 'pending' }))
      }
      if (path.endsWith('/videos/job-1')) {
        return void response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'job-1', status: 'completed' }))
      }
      if (path.includes('/videos/job-1/content')) return void response.writeHead(200, { 'content-type': 'video/mp4' }).end(MP4)
      response.writeHead(404).end()
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`, requests }
}

describe('LOOPCLAW_VIDEO_MODEL and LOOPCLAW_MUSIC_MODEL', () => {
  it('are off when unset', () => {
    expect(readMediaSettings({})).toBeUndefined()
  })

  it('read each provider, its model and its key', () => {
    expect(
      readMediaSettings({ LOOPCLAW_VIDEO_MODEL: 'openrouter/google/veo-3.1', LOOPCLAW_MUSIC_MODEL: 'fal/fal-ai/minimax-music', OPENROUTER_API_KEY: 'or-key', FAL_KEY: 'fal-key' }),
    ).toEqual({
      video: { provider: 'openrouter', model: 'google/veo-3.1', apiKey: 'or-key' },
      music: { provider: 'fal', model: 'fal-ai/minimax-music', apiKey: 'fal-key' },
    })
  })

  it('refuse an unknown provider, a bare name and a missing key, naming the variable', () => {
    expect(() => readMediaSettings({ LOOPCLAW_VIDEO_MODEL: 'acme/clip', OPENROUTER_API_KEY: 'k' })).toThrow(LoopClawConfigError)
    expect(() => readMediaSettings({ LOOPCLAW_MUSIC_MODEL: 'openrouter', OPENROUTER_API_KEY: 'k' })).toThrow(/LOOPCLAW_MUSIC_MODEL/)
    expect(() => readMediaSettings({ LOOPCLAW_VIDEO_MODEL: 'fal/fal-ai/veo3' })).toThrow(/FAL_KEY/)
  })

  it('keep the fal key out of what is printed', () => {
    const settings = { controlToken: undefined, webchatToken: undefined }
    expect(mediaSecrets({ LOOPCLAW_VIDEO_MODEL: 'fal/fal-ai/veo3', FAL_KEY: 'fal-secret-value' })).toEqual(['fal-secret-value'])
    expect(processSecrets({ env: { FAL_KEY: 'fal-secret-value', LOOPCLAW_VIDEO_MODEL: 'fal/fal-ai/veo3' } }, settings, { secrets: [] })).toContain('fal-secret-value')
  })
})

describe('LOOPCLAW_GITHUB and LOOPCLAW_HUGGINGFACE', () => {
  it('are off when unset, and take only "on"', () => {
    expect(readHubSettings({})).toEqual({})
    expect(() => readHubSettings({ LOOPCLAW_GITHUB: 'yes' })).toThrow(/LOOPCLAW_GITHUB/)
    expect(() => readHubSettings({ LOOPCLAW_HUGGINGFACE: '1' })).toThrow(/LOOPCLAW_HUGGINGFACE/)
  })

  it('read the optional tokens, and keep them out of what is printed', () => {
    const env = { LOOPCLAW_GITHUB: 'on', GITHUB_TOKEN: 'ghp-secret', LOOPCLAW_HUGGINGFACE: 'on', HF_TOKEN: 'hf-secret' }
    expect(readHubSettings(env)).toEqual({ github: { token: 'ghp-secret' }, huggingface: { token: 'hf-secret' } })
    expect(readHubSettings({ LOOPCLAW_GITHUB: 'on' })).toEqual({ github: {} })
    expect(hubSecrets(env)).toEqual(['ghp-secret', 'hf-secret'])
    expect(processSecrets({ env }, { controlToken: undefined, webchatToken: undefined }, { secrets: [] })).toEqual(expect.arrayContaining(['ghp-secret', 'hf-secret']))
  })
})

const dm = (sender: string): MessageEvent => ({ ...messageEvent('telegram', 'make it', sender), channel: { type: 'dm', id: sender } }) as MessageEvent

/** One turn through the real SDK, the model asking for `video_generate`, with the given extra settings. */
async function turn(sender: string, owners: string, extra: Record<string, string>) {
  const model = await startModelStub([{ toolCalls: [{ name: 'video_generate', args: { prompt: 'a red circle rolling' } }] }, { text: 'here it is' }])
  vi.stubEnv('OPENAI_API_BASE_URL', model.url)
  vi.stubEnv('HOME', dir('home'))
  const workspace = dir('ws')
  const chat = chatSessions({
    env: {
      LOOPCLAW_MODEL: 'openai/stub',
      OPENROUTER_API_KEY: 'sk-stub-key-0123456789',
      LOOPCLAW_WORKSPACE: workspace,
      LOOPCLAW_STATE_DIR: dir('state'),
      LOOPCLAW_OWNERS: owners,
      ...extra,
    },
    write: () => undefined,
  })
  const event = dm(sender)
  await chat.withAgent(event, async (lease) => {
    await (await lease.agent.send('make a clip')).wait()
    lease.release()
  })
  const attachments = chat.images(event)
  await chat.sessions.disposeAll()
  await model.close()
  return { model, workspace, attachments }
}

// Each case uses its own sender: the SDK keeps an opened session by id.
describe('video_generate on a chat session', () => {
  it('makes a clip for an owner in a direct message: the file is in the workspace and goes to the chat as a video', async () => {
    const endpoint = await videoEndpoint()
    const t = await turn('741', 'telegram:741', { LOOPCLAW_VIDEO_MODEL: 'openrouter/stub-video', LOOPCLAW_MEDIA_BASE_URL: endpoint.url })
    expect(advertisedTools(t.model.requests[0])).toContain('video_generate')
    expect(endpoint.requests[0]).toEqual({ method: 'POST', path: '/api/v1/videos', authorization: 'Bearer sk-stub-key-0123456789' })
    const saved = readdirSync(join(t.workspace, 'videos'))
    expect(saved).toHaveLength(1)
    expect(t.attachments).toEqual([{ kind: 'video', filename: saved[0], mediaType: 'video/mp4', data: new Uint8Array(MP4) }])
    // The SDK reads a job's status every 5 s, so the first read alone takes that long.
  }, 20_000)

  it('gives no one who is not an owner, and no one without the setting, a media or hub tool', async () => {
    const endpoint = await videoEndpoint()
    const on = { LOOPCLAW_VIDEO_MODEL: 'openrouter/stub-video', LOOPCLAW_MEDIA_BASE_URL: endpoint.url, LOOPCLAW_GITHUB: 'on', LOOPCLAW_HUGGINGFACE: 'on' }
    const stranger = await turn('742', 'telegram:999', on)
    const unset = await turn('743', 'telegram:743', {})
    for (const t of [stranger, unset]) {
      const tools = advertisedTools(t.model.requests[0])
      expect(tools.filter((name) => /^(video_generate|music_generate|github_|huggingface_)/.test(name))).toEqual([])
    }
    expect(endpoint.requests).toEqual([])
    expect(existsSync(join(stranger.workspace, 'videos'))).toBe(false)
  })

  it('offers an owner the GitHub and Hugging Face tools when they are on', async () => {
    const t = await turn('744', 'telegram:744', { LOOPCLAW_GITHUB: 'on', LOOPCLAW_HUGGINGFACE: 'on' })
    const tools = advertisedTools(t.model.requests[0])
    expect(tools).toEqual(expect.arrayContaining(['github_read', 'github_search', 'github_commits', 'github_actions', 'github_checks']))
    expect(tools.filter((name) => name.startsWith('huggingface_')).length).toBeGreaterThanOrEqual(3)
  })
})

describe('LOOPCLAW_XAI_CODE_EXECUTION', () => {
  it('is off when unset, takes only "on" and needs XAI_API_KEY, naming the variable', () => {
    expect(readXaiCodeExecutionSettings({})).toBeUndefined()
    expect(xaiCodeExecutionTools(undefined)).toEqual([])
    expect(() => readXaiCodeExecutionSettings({ LOOPCLAW_XAI_CODE_EXECUTION: 'yes', XAI_API_KEY: 'k' })).toThrow(/LOOPCLAW_XAI_CODE_EXECUTION/)
    expect(() => readXaiCodeExecutionSettings({ LOOPCLAW_XAI_CODE_EXECUTION: 'on' })).toThrow(/XAI_API_KEY/)
    expect(readXaiCodeExecutionSettings({ LOOPCLAW_XAI_CODE_EXECUTION: 'on', XAI_API_KEY: ' xai-k ', LOOPCLAW_XAI_CODE_EXECUTION_MODEL: 'grok-4.3' })).toEqual({
      apiKey: 'xai-k',
      model: 'grok-4.3',
    })
  })

  it('keeps the xAI key out of what is printed', () => {
    const env = { LOOPCLAW_XAI_CODE_EXECUTION: 'on', XAI_API_KEY: 'xai-secret-value' }
    expect(xaiCodeExecutionSecrets(env)).toEqual(['xai-secret-value'])
    expect(processSecrets({ env }, { controlToken: undefined, webchatToken: undefined }, { secrets: [] })).toContain('xai-secret-value')
  })

  it('sends the task to xAI with the configured key and model, and returns the answer and the run', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = []
    // The Responses API answer, in the shape loopzero-sdk-tools' own tests take from xAI's documentation.
    const body = {
      id: 'resp_1',
      object: 'response',
      model: 'grok-4.3',
      status: 'completed',
      output: [
        { type: 'code_interpreter_call', id: 'ci_1', status: 'completed', code: 'print(2 + 2)', outputs: [{ type: 'logs', logs: '4\n' }] },
        { type: 'message', role: 'assistant', id: 'msg_1', status: 'completed', content: [{ type: 'output_text', text: 'It is 4.' }] },
      ],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15, server_side_tool_usage_details: { code_interpreter_calls: 1 } },
      incomplete_details: null,
      error: null,
    }
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), init })
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch
    const [tool] = xaiCodeExecutionTools({ apiKey: 'xai-k', model: 'grok-4.3' }, fetchImpl)
    expect(tool?.name).toBe('code_execution')
    const result = JSON.parse(String(await tool!.handler({ task: 'add 2 and 2' }))) as Record<string, unknown>
    expect(result).toMatchObject({ ok: true, provider: 'xai', model: 'grok-4.3', answer: 'It is 4.', used_code_execution: true })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe('https://api.x.ai/v1/responses')
    expect(new Headers(calls[0]!.init?.headers).get('authorization')).toBe('Bearer xai-k')
    expect(JSON.parse(String(calls[0]!.init?.body))).toMatchObject({ model: 'grok-4.3', tools: [{ type: 'code_interpreter' }], store: false })
  })

  it('is offered to an owner in a direct message and to no one else', async () => {
    const on = { LOOPCLAW_XAI_CODE_EXECUTION: 'on', XAI_API_KEY: 'xai-k' }
    const owner = await turn('745', 'telegram:745', on)
    const stranger = await turn('746', 'telegram:999', on)
    expect(advertisedTools(owner.model.requests[0])).toContain('code_execution')
    expect(advertisedTools(stranger.model.requests[0])).not.toContain('code_execution')
  })
})
