import { createHash } from 'node:crypto'

/** An OAuth server that checks what it is sent, and whose refresh tokens are good for one use. */
export function oauthStub({ expiresIn = 3600 }: { expiresIn?: number } = {}) {
  const codes = new Map<string, { user: string; challenge: string }>()
  const refreshTokens = new Map<string, string>()
  const requests: URLSearchParams[] = []
  const state = { down: false, issued: 0 }

  const issue = (user: string): Response => {
    const number = String(++state.issued)
    refreshTokens.set(`refresh-${user}-${number}`, user)
    return Response.json({
      access_token: `access-${user}-${number}`,
      refresh_token: `refresh-${user}-${number}`,
      token_type: 'bearer',
      expires_in: expiresIn,
    })
  }
  const answer = async (body: URLSearchParams): Promise<Response> => {
    await new Promise((resolve) => setTimeout(resolve, 5))
    if (state.down) return new Response('<h1>Bad gateway</h1>', { status: 502 })
    if (body.get('client_secret') !== 'client-secret') {
      return Response.json({ error: 'invalid_client' }, { status: 401 })
    }
    if (body.get('grant_type') === 'refresh_token') {
      const token = body.get('refresh_token') ?? ''
      const user = refreshTokens.get(token)
      refreshTokens.delete(token)
      return user ? issue(user) : Response.json({ error: 'invalid_grant' }, { status: 400 })
    }
    const code = codes.get(body.get('code') ?? '')
    const verifier = body.get('code_verifier') ?? ''
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    return code?.challenge === challenge
      ? issue(code.user)
      : Response.json({ error: 'invalid_grant' }, { status: 400 })
  }
  return {
    state,
    requests,
    refreshTokens,
    fetch: ((_url: string, init: RequestInit) => {
      const body = init.body as URLSearchParams
      requests.push(body)
      return answer(body)
    }) as unknown as typeof fetch,
    /** The user accepts on the consent page at `location`; the redirect it answers with. */
    consent(location: string, user: string): string {
      const { searchParams } = new URL(location)
      const code = `code-${user}`
      codes.set(code, { user, challenge: searchParams.get('code_challenge') ?? '' })
      const back = new URL(searchParams.get('redirect_uri') ?? '')
      back.searchParams.set('code', code)
      back.searchParams.set('state', searchParams.get('state') ?? '')
      return back.href
    },
  }
}
