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
