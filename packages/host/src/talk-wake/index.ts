/**
 * `loopzero-host/talk-wake`: hears the wake phrase in the browser, on the device. A dedicated worker
 * runs sherpa-onnx's keyword spotter (WebAssembly) on the microphone's samples and reports a
 * detection; `loopzero-host/talk-capture` keeps every sample on the device until then.
 *
 * Browser-only. The worker, the engine and the model come from the talk routes, which publish
 * them as `wake` in `GET <basePath>` when the server has on-device detection on.
 */

import { TalkCaptureError } from '../talk-capture/index.js'
import type { WakeDetector } from '../talk-capture/index.js'
import type { TalkWakeDescription } from '../talk/wake-assets.js'

export type { TalkWakeDescription } from '../talk/wake-assets.js'
export type { WakeDetector } from '../talk-capture/index.js'

export interface KeywordWakeDetectorOptions {
  /** Where the talk routes live, such as `/webchat/talk`. */
  readonly basePath: string
  /** The `wake` entry of the routes' `GET <basePath>`. */
  readonly wake: TalkWakeDescription
  /** A failure of the engine after it started; the detector hears nothing more. */
  readonly onError?: (error: TalkCaptureError) => void
}

type WorkerMessage =
  | { readonly type: 'ready' }
  | { readonly type: 'failed'; readonly message: string }
  | { readonly type: 'detected'; readonly label: string }

const LABEL = /^wake(\d+)$/

/**
 * Starts the keyword spotter in a worker and resolves once its engine and model are loaded and
 * checked. Rejects with `wake_failed` when the worker cannot start them (a missing file, an
 * integrity mismatch, a browser without WebAssembly).
 */
export function startKeywordWakeDetector(
  options: KeywordWakeDetectorOptions,
): Promise<WakeDetector> {
  const worker = new Worker(`${options.basePath}/${options.wake.worker}`)
  let onDetected: ((wakeWord: string) => void) | undefined
  let ready = false
  return new Promise<WakeDetector>((resolve, reject) => {
    const failure = (message: string): TalkCaptureError =>
      new TalkCaptureError('wake_failed', `the on-device wake detector failed: ${message}`)
    const detector: WakeDetector = {
      push(samples, sampleRate) {
        worker.postMessage({ type: 'audio', samples, sampleRate })
      },
      listen(listener) {
        onDetected = listener
      },
      reset() {
        worker.postMessage({ type: 'reset' })
      },
      close() {
        worker.terminate()
      },
    }
    worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const message = event.data
      if (message.type === 'ready') {
        ready = true
        resolve(detector)
      } else if (message.type === 'failed') {
        if (ready) {
          options.onError?.(failure(message.message))
          return
        }
        worker.terminate()
        reject(failure(message.message))
      } else {
        const index = LABEL.exec(message.label)?.[1]
        const wakeWord = index === undefined ? undefined : options.wake.labels[Number(index)]
        if (wakeWord === undefined) {
          options.onError?.(failure(`it reported an unknown keyword label "${message.label}"`))
          return
        }
        onDetected?.(wakeWord)
      }
    }
    worker.onerror = (event: ErrorEvent) => {
      const error = failure(event.message || 'the worker script could not run')
      if (ready) options.onError?.(error)
      else {
        worker.terminate()
        reject(error)
      }
    }
    worker.postMessage({ type: 'start', base: options.basePath, wake: options.wake })
  })
}
