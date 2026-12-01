import { HostError } from '../host-error.js'

/** Thrown by the instance config module. Messages name keys, variables and paths, never values. */
export class InstanceConfigError extends HostError {
  readonly variable?: string

  constructor(code: string, message: string, options?: { variable?: string; cause?: unknown }) {
    super(code, message, options?.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'InstanceConfigError'
    if (options?.variable !== undefined) this.variable = options.variable
  }
}

/**
 * An include line that cannot be followed. `file` and `line` locate the include line (the
 * directive itself for a malformed one); `chain` lists the files of a cycle or of a too deep nest.
 */
export class InstanceConfigIncludeError extends InstanceConfigError {
  readonly file: string
  readonly line: number
  readonly chain?: readonly string[]

  constructor(
    code:
      | 'instance_config_include_missing'
      | 'instance_config_include_unreadable'
      | 'instance_config_include_cycle'
      | 'instance_config_include_too_deep'
      | 'instance_config_include_bad_directive',
    message: string,
    options: { file: string; line: number; chain?: readonly string[]; cause?: unknown },
  ) {
    super(code, message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'InstanceConfigIncludeError'
    this.file = options.file
    this.line = options.line
    if (options.chain !== undefined) this.chain = options.chain
  }
}
