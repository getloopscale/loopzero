import { RemoteProtocolError } from './errors.js'
import type { RemoteStream } from './transport.js'

/** The largest message the enrollment protocol carries. */
export const MAX_MESSAGE_BYTES = 64 * 1024

/** Write one message: a 4-byte big-endian length, then UTF-8 JSON. */
export async function writeMessage(
  stream: RemoteStream,
  message: Record<string, unknown>,
): Promise<void> {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  if (body.length > MAX_MESSAGE_BYTES)
    throw new RemoteProtocolError(
      `a message of ${body.length} bytes is over the ${MAX_MESSAGE_BYTES}-byte limit`,
      'message',
    )
  const frame = Buffer.alloc(4 + body.length)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, 4)
  await stream.write(new Uint8Array(frame))
}

/** Reads length-prefixed JSON messages from a stream, keeping what arrives past a message. */
export interface MessageReader {
  /** The next message, or `undefined` when the stream ended cleanly between messages. */
  next(): Promise<Record<string, unknown> | undefined>
}

export function createMessageReader(stream: RemoteStream): MessageReader {
  let buffered = Buffer.alloc(0)
  let ended = false
  async function fill(size: number): Promise<boolean> {
    while (buffered.length < size) {
      if (ended) return false
      const chunk = await stream.read()
      if (chunk === undefined) {
        ended = true
        return false
      }
      buffered = Buffer.concat([buffered, chunk])
    }
    return true
  }
  return {
    async next() {
      if (!(await fill(4))) {
        if (buffered.length === 0) return undefined
        throw new RemoteProtocolError('the stream ended inside a message header', 'message')
      }
      const length = buffered.readUInt32BE(0)
      if (length > MAX_MESSAGE_BYTES)
        throw new RemoteProtocolError(
          `a message declares ${length} bytes, over the ${MAX_MESSAGE_BYTES}-byte limit`,
          'message',
        )
      if (!(await fill(4 + length)))
        throw new RemoteProtocolError('the stream ended inside a message', 'message')
      const body = buffered.subarray(4, 4 + length).toString('utf8')
      buffered = buffered.subarray(4 + length)
      let parsed: unknown
      try {
        parsed = JSON.parse(body)
      } catch {
        throw new RemoteProtocolError('a message is not JSON', 'message')
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
        throw new RemoteProtocolError('a message is not a JSON object', 'message')
      return parsed as Record<string, unknown>
    },
  }
}
