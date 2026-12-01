import { HostError } from '../host-error.js'

/**
 * The version of the JSON every `infer` run prints. A field removed or changed in meaning raises it;
 * a field added does not.
 */
export const INFER_ENVELOPE_VERSION = 1

/** Why an `infer` run failed. Stable and machine-readable. */
export type InferErrorCode =
  /** The arguments are wrong: a missing or repeated flag, a value out of range. */
  | 'invalid_input'
  /** No capability has that `<family> <action>`. */
  | 'unknown_capability'
  /** The provider's key is not set. */
  | 'missing_credential'
  /** The provider answered with an error, or could not be reached. */
  | 'provider_failed'
  /** The provider answered, with nothing in it. */
  | 'empty_output'
  /** Anything else: a bug, reported rather than thrown. */
  | 'internal'

/** A typed `infer` failure; the registry turns it into the failure envelope. Never holds a key. */
export class InferError extends HostError {
  declare readonly code: InferErrorCode

  constructor(code: InferErrorCode, message: string, options?: { cause?: unknown }) {
    super(code, message, options)
    this.name = 'InferError'
  }
}

/** Token counts, when the provider reports them. */
export interface InferUsage {
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly totalTokens?: number
}

/** What a capability returns: who answered, and one output per item produced. */
export interface InferResult {
  readonly provider?: string
  readonly model?: string
  readonly outputs: readonly Readonly<Record<string, unknown>>[]
  readonly usage?: InferUsage
}

export interface InferSuccess extends InferResult {
  readonly version: typeof INFER_ENVELOPE_VERSION
  readonly ok: true
  /** `<family>.<action>`, e.g. `model.run`. */
  readonly capability: string
  readonly durationMs: number
}

export interface InferFailure {
  readonly version: typeof INFER_ENVELOPE_VERSION
  readonly ok: false
  /** The capability asked for, as far as it was read (`""` when none was named). */
  readonly capability: string
  readonly error: { readonly code: InferErrorCode; readonly message: string }
}

/** What an `infer` run prints, success or failure: one JSON object. */
export type InferEnvelope = InferSuccess | InferFailure

/** The flags of one run: `--name value` pairs, a name given twice keeps both values in order. */
export interface InferArgs {
  readonly flags: ReadonlyMap<string, readonly string[]>
}

/** One `<family> <action>` an app offers. */
export interface InferCapability {
  /** `<family>.<action>`: lowercase letters and `-`, e.g. `embedding.create`. */
  readonly id: string
  readonly description: string
  /** The flags it reads, for `infer list`, e.g. `--prompt <text> [--model <id>]`. */
  readonly usage: string
  run(args: InferArgs, signal?: AbortSignal): Promise<InferResult>
}

export interface InferRegistry {
  /** Every capability: id, description and usage, sorted by id. */
  list(): readonly { readonly id: string; readonly description: string; readonly usage: string }[]
  /**
   * Run `argv` (`<family> <action> [--flag value]...`; `list` alone lists) and return its envelope.
   * It never throws: every failure, a bug included, is an envelope with a code.
   */
  run(argv: readonly string[], signal?: AbortSignal): Promise<InferEnvelope>
}

const CAPABILITY_ID = /^[a-z][a-z-]*\.[a-z][a-z-]*$/
const FLAG = /^--([a-z][a-z0-9-]*)$/

const failure = (capability: string, code: InferErrorCode, message: string): InferFailure => ({
  version: INFER_ENVELOPE_VERSION,
  ok: false,
  capability,
  error: { code, message },
})

/** `--name value` pairs; a bare word, a flag with no value or a malformed name is `invalid_input`. */
export function parseInferFlags(argv: readonly string[]): InferArgs {
  const flags = new Map<string, string[]>()
  for (let at = 0; at < argv.length; at += 2) {
    const word = argv[at]
    const name = FLAG.exec(word)?.[1]
    if (name === undefined)
      throw new InferError(
        'invalid_input',
        `expected --<flag> <value>, got ${JSON.stringify(word.slice(0, 40))}`,
      )
    if (at + 1 >= argv.length) throw new InferError('invalid_input', `--${name} expects a value`)
    flags.set(name, [...(flags.get(name) ?? []), argv[at + 1]])
  }
  return { flags }
}

/** The one value of `--name`, or `undefined`; given twice is `invalid_input`. */
export function optionalFlag(args: InferArgs, name: string): string | undefined {
  const values = args.flags.get(name)
  if (values === undefined) return undefined
  if (values.length > 1) throw new InferError('invalid_input', `--${name} is given more than once`)
  return values[0]
}

/** The one value of `--name`; absent or blank is `invalid_input`. */
export function requiredFlag(args: InferArgs, name: string): string {
  const value = optionalFlag(args, name)
  if (value === undefined || value.trim() === '')
    throw new InferError('invalid_input', `--${name} is required`)
  return value
}

/** A flag no capability reads is refused, so a typo never runs a call with a default instead. */
export function rejectUnknownFlags(args: InferArgs, known: readonly string[]): void {
  const unknown = [...args.flags.keys()].filter((name) => !known.includes(name))
  if (unknown.length > 0) throw new InferError('invalid_input', `unknown flag --${unknown[0]}`)
}

/**
 * The generic half of an `infer` command: dispatch by `<family> <action>`, one JSON envelope with
 * `version` for every outcome, and typed error codes. The app supplies the capabilities; the ones in
 * this package call `loopzero-sdk`. Messages of an unexpected error are reported as `internal`.
 */
export function createInferRegistry(capabilities: readonly InferCapability[]): InferRegistry {
  const byId = new Map<string, InferCapability>()
  for (const capability of capabilities) {
    if (!CAPABILITY_ID.test(capability.id))
      throw new InferError(
        'internal',
        `capability id ${JSON.stringify(capability.id)} is not <family>.<action>`,
      )
    if (byId.has(capability.id))
      throw new InferError('internal', `capability ${capability.id} is registered twice`)
    byId.set(capability.id, capability)
  }
  const list = () =>
    [...byId.values()]
      .map(({ id, description, usage }) => ({ id, description, usage }))
      .sort((a, b) => a.id.localeCompare(b.id))
  return {
    list,
    async run(argv, signal) {
      const family = argv.length > 0 ? argv[0] : ''
      const action = argv.length > 1 ? argv[1] : undefined
      const rest = argv.slice(2)
      if (family === 'list' && action === undefined)
        return {
          version: INFER_ENVELOPE_VERSION,
          ok: true,
          capability: 'list',
          outputs: list(),
          durationMs: 0,
        }
      const id = action === undefined ? family : `${family}.${action}`
      const capability = byId.get(id)
      if (capability === undefined)
        return failure(
          id,
          'unknown_capability',
          `no capability ${JSON.stringify(id)}; run infer list`,
        )
      const started = Date.now()
      try {
        const result = await capability.run(parseInferFlags(rest), signal)
        return {
          version: INFER_ENVELOPE_VERSION,
          ok: true,
          capability: id,
          ...result,
          durationMs: Date.now() - started,
        }
      } catch (error) {
        if (error instanceof InferError) return failure(id, error.code, error.message)
        return failure(id, 'internal', error instanceof Error ? error.message : String(error))
      }
    },
  }
}

/** The process exit code for an envelope: 0 success, 2 a usage mistake, 1 any other failure. */
export function inferExitCode(envelope: InferEnvelope): 0 | 1 | 2 {
  if (envelope.ok) return 0
  return envelope.error.code === 'invalid_input' || envelope.error.code === 'unknown_capability'
    ? 2
    : 1
}
