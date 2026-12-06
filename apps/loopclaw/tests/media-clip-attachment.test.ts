import { describe, expect, it } from 'vitest'

import { clipAttachment } from '../src/tools/media-generation.js'

/**
 * OC-64: a generated clip goes to the chat as the `video` kind when it is an MP4, the format the
 * platforms that play video in place take, so Telegram plays it instead of offering a download.
 * Any other format goes as a file. Where the adapter has no video kind, `replyWithAttachments`
 * sends the MP4 again as a file.
 */
const bytes = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112])

describe('the attachment a generated clip becomes', () => {
  it('is a video for an MP4', () => {
    expect(clipAttachment({ path: '/ws/videos/clip-1.mp4', mimeType: 'video/mp4', bytes })).toEqual(
      { kind: 'video', filename: 'clip-1.mp4', mediaType: 'video/mp4', data: bytes },
    )
  })

  it('is a file for any other format', () => {
    expect(
      clipAttachment({ path: '/ws/videos/clip-1.webm', mimeType: 'video/webm', bytes }),
    ).toEqual({ kind: 'file', filename: 'clip-1.webm', mediaType: 'video/webm', data: bytes })
  })
})
