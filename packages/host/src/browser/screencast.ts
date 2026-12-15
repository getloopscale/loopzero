/**
 * Watching a tab the agent drives, and taking the mouse and the keyboard, over the CDP connection
 * the agent already uses: no container, no VNC.
 */

import { HostError } from '../host-error.js'

import { type BrowserInput, createInputTranslator } from './browser-input.js'
import { openCdpSession, type CdpSession } from './cdp-session.js'
import type { BrowserConnection } from './shared-browser.js'

/** Where the picture sits in the page, as Chromium reports it. */
export interface ScreencastMetadata {
  /** The size of the page's viewport in CSS pixels: the space mouse input is in. */
  readonly deviceWidth: number
  readonly deviceHeight: number
  readonly offsetTop: number
  readonly pageScaleFactor: number
  readonly scrollOffsetX: number
  readonly scrollOffsetY: number
  /** Seconds since the epoch. */
  readonly timestamp?: number
}

/** One picture of the tab. */
export interface ScreencastFrame {
  /** The encoded image, in the format asked for. */
  readonly data: Uint8Array
  readonly metadata: ScreencastMetadata
}

/** Options of {@link startBrowserScreencast}. */
export interface BrowserScreencastOptions {
  /** The tab, from `listBrowserTabs`. Omitted ⇒ the first one the browser lists. */
  readonly targetId?: string
  /** Omitted ⇒ `jpeg`. */
  readonly format?: 'jpeg' | 'png'
  /** 0 to 100, for `jpeg`. Omitted ⇒ 70. */
  readonly quality?: number
  /** The picture is scaled down to fit. Omitted ⇒ 1280 by 720. */
  readonly maxWidth?: number
  readonly maxHeight?: number
  /** Lets `input` reach the tab. Omitted ⇒ the caller may only watch. */
  readonly control?: boolean
}

/** A tab being watched. Iterate it for the frames; one loop at a time. */
export interface BrowserScreencast extends AsyncIterable<ScreencastFrame> {
  /** Replays a mouse or keyboard event. Rejects with `browser_view_only` without `control`. */
  input(event: BrowserInput): Promise<void>
  /** Ends the loop and leaves the tab open. */
  close(): Promise<void>
}

/** What the tests inject. */
export interface BrowserScreencastDeps {
  readonly openSession?: typeof openCdpSession
}

interface CdpFrame {
  readonly data: string
  readonly metadata: ScreencastMetadata
  readonly sessionId: number
}

/** Frames in the order they came. Chromium holds the next ones back until these are acknowledged. */
class FrameQueue {
  private readonly frames: CdpFrame[] = []
  private ended = false
  private wake: () => void = () => undefined

  push(frame: CdpFrame): void {
    this.frames.push(frame)
    this.wake()
  }

  end(): void {
    this.ended = true
    this.wake()
  }

  async take(): Promise<CdpFrame | undefined> {
    while (this.frames.length === 0 && !this.ended) {
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
    }
    return this.ended ? undefined : this.frames.shift()
  }
}

async function* framesOf(session: CdpSession, queue: FrameQueue): AsyncGenerator<ScreencastFrame> {
  for (let frame = await queue.take(); frame !== undefined; frame = await queue.take()) {
    yield { data: Buffer.from(frame.data, 'base64'), metadata: frame.metadata }
    // Acknowledged once the caller asks for more, so a slow viewer slows the browser down.
    try {
      await session.send('Page.screencastFrameAck', { sessionId: frame.sessionId })
    } catch (error) {
      if (error instanceof HostError && error.code === 'browser_cdp_closed') return
      throw error
    }
  }
}

/**
 * Starts sending pictures of a tab. Chromium sends one when the page changes, so a still page is a
 * quiet loop. The loop ends when the tab closes, when the browser goes away or at `close()`.
 */
export async function startBrowserScreencast(
  connection: BrowserConnection,
  options: BrowserScreencastOptions = {},
  deps: BrowserScreencastDeps = {},
): Promise<BrowserScreencast> {
  const session = await (deps.openSession ?? openCdpSession)(connection, options.targetId)
  const queue = new FrameQueue()
  const commandFor = createInputTranslator()
  const stopListening = session.on('Page.screencastFrame', (params) => {
    queue.push(params as CdpFrame)
  })
  const end = (): void => {
    stopListening()
    queue.end()
  }
  void session.closed.then(end)
  const { format = 'jpeg', quality = 70, maxWidth = 1280, maxHeight = 720 } = options
  try {
    await session.send('Page.enable')
    await session.send('Page.startScreencast', {
      format,
      maxWidth,
      maxHeight,
      ...(format === 'jpeg' ? { quality } : {}),
    })
  } catch (error) {
    end()
    session.close()
    throw error
  }
  const frames = framesOf(session, queue)
  return {
    [Symbol.asyncIterator]: () => frames,
    async input(event) {
      if (options.control !== true) {
        throw new HostError('browser_view_only', 'this screencast was started without control')
      }
      const { method, params } = commandFor(event)
      await session.send(method, params)
    },
    close() {
      end()
      // The browser stops the screencast of a session that ends.
      session.close()
      return session.closed
    },
  }
}
