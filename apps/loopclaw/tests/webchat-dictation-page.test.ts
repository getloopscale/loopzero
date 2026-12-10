// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type MountedWebchat, mountWebchat } from './support/webchat-page.js'

/**
 * The dictation button of the WebChat composer (getloopscale/loopzero#76): record, transcribe on the
 * server, and put the text at the cursor without sending it.
 */

let page: MountedWebchat | undefined
afterEach(async () => {
  await page?.unmount()
  page = undefined
})

const overview = (dictation: boolean) => () => ({
  model: 'openrouter/openai/gpt-4o-mini',
  platforms: [],
  schedules: [],
  composer: { models: [], efforts: [], contextWindows: {}, permissions: [], permission: 'ask', dictation },
})

/** A microphone and a recorder that hand over one chunk of "audio" when stopped. */
function stubRecording(options: { readonly denied?: boolean } = {}): { stopped: () => boolean } {
  let tracksStopped = false
  vi.stubGlobal('navigator', {
    ...navigator,
    mediaDevices: {
      getUserMedia: () =>
        options.denied === true
          ? Promise.reject(new DOMException('denied', 'NotAllowedError'))
          : Promise.resolve({ getTracks: () => [{ stop: () => (tracksStopped = true) }] }),
    },
  })
  class FakeRecorder {
    static isTypeSupported = (): boolean => true
    readonly mimeType = 'audio/webm;codecs=opus'
    ondataavailable: ((event: { data: Blob }) => void) | null = null
    onstop: (() => void) | null = null
    start(): void {}
    stop(): void {
      this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: this.mimeType }) })
      this.onstop?.()
    }
  }
  vi.stubGlobal('MediaRecorder', FakeRecorder)
  return { stopped: () => tracksStopped }
}

const transcribed: { type: string | null; size: number }[] = []
const dictationRoute =
  (answer: () => Response) =>
  async (request: Request): Promise<Response | undefined> => {
    if (new URL(request.url).pathname !== '/webchat/dictation') return undefined
    transcribed.push({ type: request.headers.get('content-type'), size: (await request.arrayBuffer()).byteLength })
    return answer()
  }

const textarea = (): HTMLTextAreaElement => page!.container.querySelector('textarea')!
const dictateButton = (): HTMLButtonElement | null =>
  page!.container.querySelector<HTMLButtonElement>('button[data-dictation]')

async function type(value: string): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), value)
    textarea().dispatchEvent(new Event('input', { bubbles: true }))
  })
  textarea().setSelectionRange(value.length, value.length)
}

async function dictate(): Promise<void> {
  await act(async () => dictateButton()!.click())
  await vi.waitFor(() => expect(dictateButton()!.getAttribute('aria-pressed')).toBe('true'))
  await act(async () => dictateButton()!.click())
}

describe('dictating into the composer', () => {
  it('puts the transcript at the cursor and sends nothing', async () => {
    transcribed.length = 0
    const recording = stubRecording()
    page = await mountWebchat({
      overview: overview(true),
      routes: dictationRoute(() => Response.json({ text: 'olá mundo' })),
    })
    await vi.waitFor(() => expect(dictateButton()).not.toBeNull())
    await type('draft')

    await dictate()

    await vi.waitFor(() => expect(textarea().value).toBe('draft olá mundo'))
    expect(transcribed).toEqual([{ type: 'audio/webm;codecs=opus', size: 3 }])
    expect(page.posted).toEqual([])
    expect(recording.stopped()).toBe(true)
  })

  it('offers no dictation when the server has none', async () => {
    page = await mountWebchat({ overview: overview(false) })

    await vi.waitFor(() => expect(page!.container.querySelector('select, textarea')).not.toBeNull())

    expect(dictateButton()).toBeNull()
  })

  it('says why a transcription failed', async () => {
    stubRecording()
    page = await mountWebchat({
      overview: overview(true),
      routes: dictationRoute(() =>
        Response.json({ error: 'talk transcription failed: HTTP 401: bad key' }, { status: 502 }),
      ),
    })
    await vi.waitFor(() => expect(dictateButton()).not.toBeNull())

    await dictate()

    await vi.waitFor(() =>
      expect(page!.container.textContent).toContain('Dictation failed: talk transcription failed: HTTP 401: bad key'),
    )
    expect(textarea().value).toBe('')
  })

  it('says so when the browser keeps the microphone', async () => {
    stubRecording({ denied: true })
    page = await mountWebchat({ overview: overview(true) })
    await vi.waitFor(() => expect(dictateButton()).not.toBeNull())

    await act(async () => dictateButton()!.click())

    await vi.waitFor(() =>
      expect(page!.container.textContent).toContain('The browser did not give the page the microphone.'),
    )
    expect(dictateButton()!.getAttribute('aria-pressed')).toBe('false')
  })
})
