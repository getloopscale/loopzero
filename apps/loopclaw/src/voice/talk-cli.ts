/**
 * `loopclaw talk fetch-wake-model` (OC-101): downloads the on-device wake detector's model, checked
 * against its pinned hashes, where the WebChat's talk mode reads it. The engine is built by the
 * framework's `loopzero-talk-wake build-engine`.
 */

import { fetchWakeModel, type FetchWakeModelOptions } from 'loopzero-host/talk'

import { UsageError } from '../cli-args.js'

export interface TalkCommandIo {
  readonly env: Readonly<Record<string, string | undefined>>
  readonly stdout: { write(text: string): unknown }
}

export async function talkCommand(
  args: readonly string[],
  io: TalkCommandIo,
  fetchModel: (options: FetchWakeModelOptions) => Promise<string> = fetchWakeModel,
): Promise<number> {
  if (args.length !== 1 || args[0] !== 'fetch-wake-model') {
    throw new UsageError('loopclaw talk: expected fetch-wake-model')
  }
  const dir = (io.env.LOOPCLAW_TALK_WAKE_MODEL_DIR ?? '').trim()
  const fetched = await fetchModel(dir === '' ? {} : { dir })
  io.stdout.write(`Wake model fetched and verified: ${fetched}\n`)
  return 0
}
