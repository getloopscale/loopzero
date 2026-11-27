import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  loopZeroFetch,
  LoopZeroFetchError,
} from '../../packages/loopzero/src/client/loopzero-fetch.js'

// Mock fetch globally
const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)
vi.stubGlobal('location', { origin: 'http://localhost:3000' })

function jsonResponse(data: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
}

function errorResponse(code: string, message: string, status: number, issues?: unknown[]) {
  return jsonResponse({ error: { code, message, ...(issues ? { issues } : {}) } }, status)
}

beforeEach(() => {
  mockFetch.mockReset()
})

describe('loopZeroFetch', () => {
  it('should call globalThis.fetch with the URL', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }))
    await loopZeroFetch('/api/health')
    expect(mockFetch).toHaveBeenCalledTimes(1)
    const calledUrl = mockFetch.mock.calls[0][0] as string
    expect(calledUrl).toContain('/api/health')
  })

  it('should append query params to URL', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ users: [] }))
    await loopZeroFetch('/api/users', { query: { search: 'alice' } } as never)
    const calledUrl = mockFetch.mock.calls[0][0] as string
    expect(calledUrl).toContain('search=alice')
  })

  it('should send JSON body with Content-Type header', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: '1' }))
    await loopZeroFetch('/api/users', { body: { name: 'bob' } } as never)
    const init = mockFetch.mock.calls[0][1] as RequestInit
    expect(init.body).toBe(JSON.stringify({ name: 'bob' }))
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  })

  // getloopscale/loopzero#465 — the behaviour half of the type fix. `method` was omitted from the
  // options type while `buildRequestInit` read it, so the call a consumer could actually write
  // produced a GET carrying a JSON body and no `X-LoopZero-Action`: the POST route was never reached,
  // and the only place it showed was the network panel.
  it('sends the method it was given, with the CSRF header a mutating request needs', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ id: '1' }))

    await loopZeroFetch('/api/users', { method: 'POST', body: { name: 'bob' } } as never)

    const init = mockFetch.mock.calls[0][1] as RequestInit
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['X-LoopZero-Action']).toBe('1')
  })

  it('leaves a GET without the CSRF header, so it stays cacheable', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ users: [] }))

    await loopZeroFetch('/api/users')

    const init = mockFetch.mock.calls[0][1] as RequestInit
    expect(init.method).toBeUndefined()
    expect((init.headers as Record<string, string>)['X-LoopZero-Action']).toBeUndefined()
  })

  it('should return parsed JSON on success', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ users: [{ name: 'alice' }] }))
    const result = await loopZeroFetch('/api/users')
    expect(result).toEqual({ users: [{ name: 'alice' }] })
  })

  it('should throw LoopZeroFetchError on non-ok response', async () => {
    mockFetch.mockResolvedValue(errorResponse('NOT_FOUND', 'Not found', 404))
    await expect(loopZeroFetch('/api/missing')).rejects.toThrow(LoopZeroFetchError)
  })

  it('should have status on LoopZeroFetchError', async () => {
    mockFetch.mockResolvedValue(errorResponse('NOT_FOUND', 'Not found', 404))
    try {
      await loopZeroFetch('/api/missing')
    } catch (err) {
      expect(err).toBeInstanceOf(LoopZeroFetchError)
      expect((err as LoopZeroFetchError).status).toBe(404)
    }
  })

  it('should have code on LoopZeroFetchError', async () => {
    mockFetch.mockResolvedValue(errorResponse('VALIDATION_ERROR', 'Invalid', 400))
    try {
      await loopZeroFetch('/api/users')
    } catch (err) {
      expect((err as LoopZeroFetchError).code).toBe('VALIDATION_ERROR')
    }
  })

  it('should have issues on LoopZeroFetchError for validation errors', async () => {
    const issues = [{ path: ['name'], message: 'Required' }]
    mockFetch.mockResolvedValue(errorResponse('VALIDATION_ERROR', 'Invalid', 400, issues))
    try {
      await loopZeroFetch('/api/users')
    } catch (err) {
      expect((err as LoopZeroFetchError).issues).toEqual(issues)
    }
  })

  it('should pass custom headers', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }))
    await loopZeroFetch('/api/health', { headers: { Authorization: 'Bearer token' } })
    const init = mockFetch.mock.calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer token')
  })

  it('should not send body for requests without body option', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }))
    await loopZeroFetch('/api/health')
    const init = mockFetch.mock.calls[0][1] as RequestInit
    expect(init.body).toBeUndefined()
  })

  it('should handle 204 No Content without JSON parse (EC-1)', async () => {
    mockFetch.mockResolvedValue(new Response(null, { status: 204 }))
    const result = await loopZeroFetch('/api/users/1')
    expect(result).toBeNull()
  })

  it('should skip undefined query values', async () => {
    mockFetch.mockResolvedValue(jsonResponse({ users: [] }))
    await loopZeroFetch('/api/users', { query: { search: 'a', page: undefined } } as never)
    const calledUrl = mockFetch.mock.calls[0][0] as string
    expect(calledUrl).toContain('search=a')
    expect(calledUrl).not.toContain('undefined')
  })

  it('should handle empty content-length', async () => {
    mockFetch.mockResolvedValue(
      new Response('', {
        status: 200,
        headers: { 'content-length': '0' },
      }),
    )
    const result = await loopZeroFetch('/api/empty')
    expect(result).toBeNull()
  })
})
