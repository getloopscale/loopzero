/** What reading a JSON request body found. */
export type JsonBodyResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: 'too_large' | 'not_json' | 'empty' }

/**
 * The request body parsed as JSON, read up to `limit` bytes. A declared `content-length` over the
 * limit is refused before any byte is read; a body that grows past it is cancelled.
 */
export async function readJsonBody(request: Request, limit: number): Promise<JsonBodyResult> {
  const declared = request.headers.get('content-length')
  if (declared !== null && Number(declared) > limit) return { ok: false, reason: 'too_large' }
  if (request.body === null) return { ok: false, reason: 'empty' }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return { ok: false, reason: 'too_large' }
    }
    chunks.push(value)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return { ok: false, reason: 'empty' }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    // Not JSON is an answer the caller turns into a 400, not an error to raise.
    return { ok: false, reason: 'not_json' }
  }
}

/** What reading a raw request body up to a limit found. */
export type CappedBodyResult =
  | { readonly ok: true; readonly body: Uint8Array<ArrayBuffer> }
  | { readonly ok: false; readonly reason: 'too_large' }

/**
 * The raw request body, read up to `limit` bytes. A declared `content-length` over the limit is
 * refused before any byte is read; a body that grows past it (a chunked one declares no length)
 * is cancelled without waiting for the cancel to settle. A read that fails (the client went away)
 * rejects with that error.
 */
export async function readCappedBody(request: Request, limit: number): Promise<CappedBodyResult> {
  const declared = request.headers.get('content-length')
  if (declared !== null && Number(declared) > limit) return { ok: false, reason: 'too_large' }
  if (request.body === null) return { ok: true, body: new Uint8Array() }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = request.body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      // The refusal is the answer; a cancel that fails must not replace it or hold it back.
      reader.cancel().catch(() => undefined)
      return { ok: false, reason: 'too_large' }
    }
    chunks.push(value)
  }
  const body = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, body }
}
