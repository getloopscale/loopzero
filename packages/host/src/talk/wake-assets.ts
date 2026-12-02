import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { TalkError, type TalkErrorCode } from './talk-error.js'
import { readSentencePieceModel, wakeKeywords, type WakeKeywordTuning } from './wake-keywords.js'
import { WAKE_WORKER_FILE } from './wake-worker.js'

/** A file the wake detector needs, with the SHA-256 it must have. */
export interface PinnedFile {
  readonly name: string
  /** Lowercase hex. */
  readonly sha256: string
  readonly contentType: string
}

/** A file the browser fetches, by its path under the talk routes and its subresource integrity. */
export interface TalkWakeFile {
  readonly path: string
  readonly integrity: string
}

/**
 * What a browser needs to start the on-device wake detector, published by the talk routes'
 * `GET <basePath>` under `wake`. Paths are relative to the routes' base path.
 */
export interface TalkWakeDescription {
  /** The detector's worker script, served with its own policy allowing WebAssembly. */
  readonly worker: string
  readonly engine: {
    /** The Emscripten glue and sherpa-onnx's keyword-spotter wrapper, loaded by the worker. */
    readonly script: string
    readonly api: string
    readonly wasm: TalkWakeFile
  }
  readonly model: {
    readonly encoder: TalkWakeFile
    readonly decoder: TalkWakeFile
    readonly joiner: TalkWakeFile
    readonly tokens: TalkWakeFile
  }
  /** The keyword list, in the model's pieces, each line labelled `wake<i>`. */
  readonly keywords: string
  /** `labels[i]` is the wake word of `wake<i>`. */
  readonly labels: readonly string[]
  /** The rate the detector expects. */
  readonly sampleRate: number
}

/** The files the talk routes serve under `<basePath>/wake/`, and what they tell the browser. */
export interface WakeAssets {
  readonly description: TalkWakeDescription
  /** By file name: the bytes, already checked against their pins, and the media type. */
  readonly files: ReadonlyMap<string, { readonly bytes: Uint8Array; readonly contentType: string }>
}

/** Runs a command and resolves with its exit code and the tail of its combined output. */
export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: { readonly cwd?: string },
) => Promise<{ readonly exitCode: number; readonly output: string }>

const SCRIPT = 'text/javascript; charset=utf-8'
const BINARY = 'application/octet-stream'

/** The build command's name, as `bin` in this package's manifest spells it. */
export const WAKE_CLI = 'loopzero-talk-wake'

/**
 * The keyword-spotting engine: sherpa-onnx v2.0.3's KWS WebAssembly target, built by
 * `wake-engine/Dockerfile` (`loopzero-talk-wake build-engine`). The hashes are of that build's
 * output, which is bit-identical across builds (two clean builds compared on 2026-12-02).
 */
export const WAKE_ENGINE = {
  id: 'sherpa-onnx-2.0.3-kws-wasm',
  script: 'sherpa-onnx-wasm-kws-main.js',
  api: 'sherpa-onnx-kws.js',
  wasm: 'sherpa-onnx-wasm-kws-main.wasm',
  files: [
    {
      name: 'sherpa-onnx-wasm-kws-main.js',
      sha256: '42a857afca194a73b1b72cf086c63a6d90d10279dca604714b5508ca42851d8f',
      contentType: SCRIPT,
    },
    {
      name: 'sherpa-onnx-wasm-kws-main.wasm',
      sha256: '5cd48ea3a3997254ea27f90797893ed0dff5ef31b5fec72a868c45ce945c9207',
      contentType: 'application/wasm',
    },
    {
      name: 'sherpa-onnx-kws.js',
      sha256: '03b44e372795fd907e84eecd29419e1d052dc6704ac06935c9bf9fe19b3e3434',
      contentType: SCRIPT,
    },
    {
      name: 'LICENSE.sherpa-onnx',
      sha256: 'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',
      contentType: 'text/plain; charset=utf-8',
    },
  ] satisfies readonly PinnedFile[],
} as const

/**
 * The keyword-spotting model: sherpa-onnx's English zipformer KWS model trained on GigaSpeech
 * (about 3.3 M parameters, Apache-2.0), int8. Fetched from sherpa-onnx's GitHub release by
 * `loopzero-talk-wake fetch-model`; the archive and every file kept from it are pinned.
 */
export const WAKE_MODEL = {
  id: 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
  archiveUrl:
    'https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01.tar.bz2',
  archiveSha256: 'f170013b4716e41b62b9bfd809687c207cef798ef9bc6534d524e17af9b6561a',
  archiveRoot: 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01',
  encoder: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  decoder: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  joiner: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
  tokens: 'tokens.txt',
  tokenizer: 'bpe.model',
  files: [
    {
      name: 'encoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
      sha256: '1e721676515bcd42a186979733981213c66c80db680e1cc582dfedf3be76e678',
      contentType: BINARY,
    },
    {
      name: 'decoder-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
      sha256: 'e40ff43297abe815e8898494c17e71bba2152d9d40fa3eb803f75d0f7533329a',
      contentType: BINARY,
    },
    {
      name: 'joiner-epoch-12-avg-2-chunk-16-left-64.int8.onnx',
      sha256: 'eae9da0c7e1e6c6a3f4cc42d167899c388f6c6701b94cb96320e4f55df79624c',
      contentType: BINARY,
    },
    {
      name: 'tokens.txt',
      sha256: 'fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53',
      contentType: 'text/plain; charset=utf-8',
    },
    {
      name: 'bpe.model',
      sha256: 'c8a2a0129c4ab8e463164c142f82d25649661b122c8cd0b7aab5c9e80b90ad24',
      contentType: BINARY,
    },
    // The model card, which states its license (Apache-2.0).
    {
      name: 'README.md',
      sha256: '74e42d37d63acd2366b042151d576fcc0c4917a41de339414a37f1e79f4e80e2',
      contentType: 'text/markdown; charset=utf-8',
    },
    // The model's own recordings (16 kHz speech with "light up", "lovely child" and "forever"),
    // which the engine's integration test listens to. Never served.
    {
      name: 'test_wavs/0.wav',
      sha256: '6bc58a4efdf20daac252b6b1502632601a71efe0308f6757dc1eda34891a7e4f',
      contentType: 'audio/wav',
    },
    {
      name: 'test_wavs/1.wav',
      sha256: '5143a6ba93c4b274e2c4ac22deb75c2c48936c853f0519add1de828b6c79cc5a',
      contentType: 'audio/wav',
    },
  ] satisfies readonly PinnedFile[],
} as const

/** Where `build-engine` puts the engine by default: `~/.loopzero/talk-wake/engine/<id>`. */
export const defaultWakeEngineDir = (home: string = homedir()): string =>
  join(home, '.loopzero', 'talk-wake', 'engine', WAKE_ENGINE.id)

/** Where `fetch-model` puts the model by default: `~/.loopzero/talk-wake/models/<id>`. */
export const defaultWakeModelDir = (home: string = homedir()): string =>
  join(home, '.loopzero', 'talk-wake', 'models', WAKE_MODEL.id)

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
const integrity = (hex: string): string => `sha256-${Buffer.from(hex, 'hex').toString('base64')}`

/**
 * Reads each pinned file from `dir` and checks its SHA-256. A missing file fails with
 * `missing.code` and `missing.hint`; a file with other bytes fails with `wake_file_mismatch`.
 */
export function verifyPinnedFiles(
  dir: string,
  files: readonly PinnedFile[],
  missing: { readonly code: TalkErrorCode; readonly hint: string } = {
    code: 'wake_file_mismatch',
    hint: 'the file is missing',
  },
): Map<string, Uint8Array> {
  const verified = new Map<string, Uint8Array>()
  for (const file of files) {
    const path = join(dir, file.name)
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(readFileSync(path))
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause
      throw new TalkError(missing.code, `${path} does not exist: ${missing.hint}`, { cause })
    }
    const actual = sha256(bytes)
    if (actual !== file.sha256) {
      throw new TalkError(
        'wake_file_mismatch',
        `${path} has SHA-256 ${actual}, but ${file.sha256} is pinned; remove it and fetch or build it again`,
      )
    }
    verified.set(file.name, bytes)
  }
  return verified
}

/** Spawns `command` with no shell and keeps the last 4 KB of its stdout and stderr. */
const spawnCommand: CommandRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      cwd: options?.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let output = ''
    const keep = (chunk: Buffer): void => {
      output = (output + chunk.toString('utf8')).slice(-4096)
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.once('error', reject)
    child.once('close', (code) => {
      resolve({ exitCode: code ?? 1, output })
    })
  })

/** The package's root, found from this module whether it runs from `src/` or a `dist/` chunk. */
function packageRoot(): string {
  let dir = dirname(fileURLToPath(import.meta.url))
  for (;;) {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      const { name } = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }
      if (name === 'loopzero-host') return dir
    }
    const parent = dirname(dir)
    if (parent === dir) throw new Error('loopzero-host: cannot find its own package.json')
    dir = parent
  }
}

/** A sibling path to build into, so a failed run never leaves a half-written `target`. */
const scratchBeside = (target: string): string =>
  `${target}.partial-${randomBytes(4).toString('hex')}`

async function install(scratch: string, target: string): Promise<void> {
  await rm(target, { recursive: true, force: true })
  await mkdir(dirname(target), { recursive: true })
  await rename(scratch, target)
}

export interface BuildWakeEngineOptions {
  /** Where the engine goes. Default {@link defaultWakeEngineDir}. */
  readonly outDir?: string
  /** Test seam: runs `docker`. */
  readonly run?: CommandRunner
}

/**
 * Builds the engine with Docker from `wake-engine/Dockerfile` (pinned image and commit, no cache)
 * and installs it in `outDir` only when every output file matches its pin.
 */
export async function buildWakeEngine(options: BuildWakeEngineOptions = {}): Promise<string> {
  const outDir = options.outDir ?? defaultWakeEngineDir()
  const run = options.run ?? spawnCommand
  const scratch = scratchBeside(outDir)
  try {
    const result = await run('docker', [
      'build',
      '--no-cache',
      '--output',
      `type=local,dest=${scratch}`,
      join(packageRoot(), 'wake-engine'),
    ])
    if (result.exitCode !== 0) {
      throw new TalkError(
        'wake_build_failed',
        `docker build of the wake engine exited ${result.exitCode}: ${result.output.slice(-1500)}`,
      )
    }
    verifyPinnedFiles(scratch, WAKE_ENGINE.files)
    await install(scratch, outDir)
    return outDir
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export interface FetchWakeModelOptions {
  /** Where the model goes. Default {@link defaultWakeModelDir}. */
  readonly dir?: string
  /** Test seam: the download. */
  readonly fetch?: (url: string) => Promise<Response>
  /** Test seam: runs `tar`, which unpacks the `.tar.bz2`. */
  readonly run?: CommandRunner
}

/**
 * Downloads the pinned model archive, checks its SHA-256, unpacks the files the detector uses and
 * checks each of them. Nothing is installed unless every check passes; a model already in place
 * with the pinned hashes is kept without a download.
 */
export async function fetchWakeModel(options: FetchWakeModelOptions = {}): Promise<string> {
  const dir = options.dir ?? defaultWakeModelDir()
  const download = options.fetch ?? ((url: string) => fetch(url, { redirect: 'follow' }))
  const run = options.run ?? spawnCommand
  try {
    verifyPinnedFiles(dir, WAKE_MODEL.files)
    return dir
  } catch (error) {
    // Anything not yet in place, or not as pinned, is fetched again below.
    if (!(error instanceof TalkError)) throw error
  }
  let response: Response
  try {
    response = await download(WAKE_MODEL.archiveUrl)
  } catch (cause) {
    throw new TalkError('wake_fetch_failed', `could not download ${WAKE_MODEL.archiveUrl}`, {
      cause,
    })
  }
  if (!response.ok) {
    throw new TalkError(
      'wake_fetch_failed',
      `downloading ${WAKE_MODEL.archiveUrl} answered HTTP ${response.status}`,
    )
  }
  const archive = new Uint8Array(await response.arrayBuffer())
  const actual = sha256(archive)
  if (actual !== WAKE_MODEL.archiveSha256) {
    throw new TalkError(
      'wake_file_mismatch',
      `${WAKE_MODEL.archiveUrl} has SHA-256 ${actual}, but ${WAKE_MODEL.archiveSha256} is pinned`,
    )
  }
  const scratch = scratchBeside(dir)
  try {
    await mkdir(scratch, { recursive: true })
    const archivePath = join(scratch, 'model.tar.bz2')
    await writeFile(archivePath, archive)
    const members = WAKE_MODEL.files.map((file) => `${WAKE_MODEL.archiveRoot}/${file.name}`)
    let result: { exitCode: number; output: string }
    try {
      result = await run('tar', ['-xjf', archivePath, '-C', scratch, ...members])
    } catch (cause) {
      throw new TalkError('wake_fetch_failed', 'unpacking the model needs `tar` with bzip2', {
        cause,
      })
    }
    if (result.exitCode !== 0) {
      throw new TalkError(
        'wake_fetch_failed',
        `tar could not unpack the model (exit ${result.exitCode}): ${result.output.slice(-1000)}`,
      )
    }
    const unpacked = join(scratch, WAKE_MODEL.archiveRoot)
    verifyPinnedFiles(unpacked, WAKE_MODEL.files)
    await install(unpacked, dir)
    return dir
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

export interface LoadWakeAssetsOptions {
  /** Default {@link defaultWakeEngineDir}. */
  readonly engineDir?: string
  /** Default {@link defaultWakeModelDir}. */
  readonly modelDir?: string
  /**
   * Written as they are spoken: the spotter hears word boundaries, so "hey loop zero" is heard in
   * speech that says "loop zero" and "hey loopzero" is not, while `matchWakeWord` on the server
   * ignores the spaces and accepts both.
   */
  readonly wakeWords: readonly string[]
  readonly tuning?: WakeKeywordTuning
}

/**
 * Checks the built engine and the fetched model against their pins and spells the wake words in
 * the model's pieces: everything the talk routes serve for on-device detection. A missing engine
 * or model fails with the command that provides it.
 */
export function loadWakeAssets(options: LoadWakeAssetsOptions): WakeAssets {
  const engineDir = options.engineDir ?? defaultWakeEngineDir()
  const modelDir = options.modelDir ?? defaultWakeModelDir()
  const engine = verifyPinnedFiles(engineDir, WAKE_ENGINE.files, {
    code: 'wake_engine_missing',
    hint: `build the wake engine with \`${WAKE_CLI} build-engine --out ${engineDir}\` (needs Docker)`,
  })
  const model = verifyPinnedFiles(modelDir, WAKE_MODEL.files, {
    code: 'wake_model_missing',
    hint: `fetch the wake model with \`${WAKE_CLI} fetch-model --dir ${modelDir}\``,
  })
  const keywords = wakeKeywords(
    readSentencePieceModel(model.get(WAKE_MODEL.tokenizer)!),
    options.wakeWords,
    options.tuning,
  )
  const files = new Map<string, { bytes: Uint8Array; contentType: string }>()
  for (const file of WAKE_ENGINE.files) {
    if (file.name.startsWith('LICENSE')) continue
    files.set(file.name, { bytes: engine.get(file.name)!, contentType: file.contentType })
  }
  for (const file of WAKE_MODEL.files) {
    const runtime: readonly string[] = [
      WAKE_MODEL.encoder,
      WAKE_MODEL.decoder,
      WAKE_MODEL.joiner,
      WAKE_MODEL.tokens,
    ]
    if (!runtime.includes(file.name)) continue
    files.set(file.name, { bytes: model.get(file.name)!, contentType: file.contentType })
  }
  const served = (name: string): TalkWakeFile => {
    const pin = [...WAKE_ENGINE.files, ...WAKE_MODEL.files].find((file) => file.name === name)!
    return { path: `wake/${name}`, integrity: integrity(pin.sha256) }
  }
  return {
    files,
    description: {
      worker: `wake/${WAKE_WORKER_FILE}`,
      engine: {
        script: `wake/${WAKE_ENGINE.script}`,
        api: `wake/${WAKE_ENGINE.api}`,
        wasm: served(WAKE_ENGINE.wasm),
      },
      model: {
        encoder: served(WAKE_MODEL.encoder),
        decoder: served(WAKE_MODEL.decoder),
        joiner: served(WAKE_MODEL.joiner),
        tokens: served(WAKE_MODEL.tokens),
      },
      keywords: keywords.text,
      labels: keywords.labels,
      sampleRate: 16_000,
    },
  }
}
