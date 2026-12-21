import { generateKeyPairSync } from 'node:crypto'

import { AgentCard } from '@a2a-js/sdk'
import { describe, expect, it } from 'vitest'

import {
  a2aCardResponse,
  generateAgentCardSignature,
  verifyAgentCardSignature,
  type BuildA2ACardOptions,
} from '../../src/a2a-entry.js'

const cardOptions: BuildA2ACardOptions = { name: 'signed', url: 'https://agents.example.com/a2a' }

function keys() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const sign = generateAgentCardSignature(privateKey, {
    alg: 'ES256',
    kid: 'card-key',
    typ: 'JOSE',
  })
  const verify = verifyAgentCardSignature(() => Promise.resolve(publicKey))
  return { sign, verify }
}

async function cardFrom(res: Response): Promise<AgentCard> {
  return AgentCard.fromJSON(await res.json())
}

describe('a signed A2A agent card', () => {
  it('verifies against the public key of the signer', async () => {
    const { sign, verify } = keys()

    const card = await cardFrom(
      await a2aCardResponse(cardOptions, new Request('https://x/card'), { sign }),
    )

    await expect(verify(card)).resolves.toBeUndefined()
  })

  it('fails verification once a field is changed', async () => {
    const { sign, verify } = keys()
    const card = await cardFrom(
      await a2aCardResponse(cardOptions, new Request('https://x/card'), { sign }),
    )

    const tampered = {
      ...card,
      supportedInterfaces: card.supportedInterfaces.map((i) => ({
        ...i,
        url: 'https://evil.example.com/a2a',
      })),
    }

    await expect(verify(tampered)).rejects.toThrow()
  })

  it('keeps the same ETag across requests, so clients can reuse it', async () => {
    const { sign } = keys()

    const first = await a2aCardResponse(cardOptions, new Request('https://x/card'), { sign })
    const second = await a2aCardResponse(cardOptions, new Request('https://x/card'), { sign })

    expect(second.headers.get('etag')).toBe(first.headers.get('etag'))
  })

  it('serves an unsigned card when no signer is given', async () => {
    const card = await cardFrom(await a2aCardResponse(cardOptions, new Request('https://x/card')))

    expect(card.signatures).toEqual([])
  })
})
