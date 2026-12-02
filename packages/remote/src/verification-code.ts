import { createHash, randomBytes } from 'node:crypto'

import { domainBytes } from './encoding.js'

const DOMAIN = 'loopzero/remote-verification-code/v1'

/** What a joining device says about itself; display text, never authority. */
export interface DeviceDescription {
  readonly platform: string
  readonly capabilities: readonly string[]
}

/** Everything the six digits bind: the instance, the invite, the key, what it claims to be, and the server's nonce. */
export interface VerificationInput {
  readonly instance_id: string
  readonly invite_id: string
  readonly peer_key: string
  readonly label: string
  // `| undefined` stays: a caller under exactOptionalPropertyTypes passes a request's absent description as is.
  // eslint-disable-next-line sonarjs/no-redundant-optional
  readonly description?: DeviceDescription | undefined
  readonly nonce: string
}

/** 128 random bits in hex, drawn by the instance after it recorded the redeeming key. */
export function generateNonce(): string {
  return randomBytes(16).toString('hex')
}

/**
 * The six digits the joining device and the owner both see: SHA-256 over a domain tag and the
 * canonical input, first four bytes big-endian, modulo one million. The nonce is drawn by the
 * instance after the redeeming key is fixed, so a thief of the invite cannot search for a key whose
 * code matches the honest device's: each try matches with probability one in a million, and the
 * invite allows one pending request. It is for comparison by a person, not a credential.
 */
export function verificationCode(input: VerificationInput): string {
  const value = {
    instance_id: input.instance_id,
    invite_id: input.invite_id,
    peer_key: input.peer_key,
    label: input.label,
    description:
      input.description === undefined
        ? null
        : {
            platform: input.description.platform,
            capabilities: [...input.description.capabilities],
          },
    nonce: input.nonce,
  }
  const digest = createHash('sha256').update(domainBytes(DOMAIN, value)).digest()
  return String(digest.readUInt32BE(0) % 1_000_000).padStart(6, '0')
}
