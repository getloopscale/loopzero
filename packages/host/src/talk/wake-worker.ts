/** Where the talk routes serve the wake detector's worker, under `<basePath>/wake/`. */
export const WAKE_WORKER_FILE = 'worker.js'

/**
 * The worker's own Content-Security-Policy. A dedicated worker loaded from the network runs under
 * the policy its script was served with, not the page's, so the page keeps `default-src 'self'`
 * and only this worker may compile WebAssembly.
 */
export const WAKE_WORKER_POLICY =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'"

/**
 * The wake detector's worker. Messages in: `start` (a `TalkWakeDescription` and the base path),
 * `audio` (16-bit samples and their rate), `reset`. Messages out: `ready`, `failed` (a message),
 * `detected` (the keyword's label, `wake<i>`).
 *
 * The WebAssembly binary and every model file are fetched with their subresource integrity, so the
 * browser refuses bytes other than the pinned ones; the two engine scripts come from the same
 * origin, which checked them against their pins before serving them.
 */
export const WAKE_WORKER_JS = `'use strict'
let spotter
let stream
const failed = (error) => {
  postMessage({ type: 'failed', message: String((error && error.message) || error) })
}
const fetchPinned = async (base, file) => {
  const response = await fetch(base + '/' + file.path, { integrity: file.integrity })
  if (!response.ok) throw new Error('fetching ' + file.path + ' answered HTTP ' + response.status)
  return new Uint8Array(await response.arrayBuffer())
}
async function start(base, wake) {
  const [wasm, encoder, decoder, joiner, tokens] = await Promise.all([
    fetchPinned(base, wake.engine.wasm),
    fetchPinned(base, wake.model.encoder),
    fetchPinned(base, wake.model.decoder),
    fetchPinned(base, wake.model.joiner),
    fetchPinned(base, wake.model.tokens),
  ])
  await new Promise((resolve, reject) => {
    self.Module = {
      wasmBinary: wasm.buffer,
      onRuntimeInitialized: resolve,
      onAbort: (what) => reject(new Error('the wake engine aborted: ' + what)),
      print: () => undefined,
      printErr: () => undefined,
    }
    importScripts(base + '/' + wake.engine.script, base + '/' + wake.engine.api)
  })
  const files = self.Module.FS
  files.writeFile('/encoder.onnx', encoder)
  files.writeFile('/decoder.onnx', decoder)
  files.writeFile('/joiner.onnx', joiner)
  files.writeFile('/tokens.txt', tokens)
  spotter = createKws(self.Module, {
    featConfig: { samplingRate: wake.sampleRate, featureDim: 80 },
    modelConfig: {
      transducer: { encoder: '/encoder.onnx', decoder: '/decoder.onnx', joiner: '/joiner.onnx' },
      tokens: '/tokens.txt',
      provider: 'cpu',
      modelType: '',
      numThreads: 1,
      debug: 0,
      modelingUnit: '',
      bpeVocab: '',
    },
    maxActivePaths: 4,
    numTrailingBlanks: 1,
    keywordsScore: 1.0,
    keywordsThreshold: 0.25,
    // The list itself, not a file: keywords_buf, which the engine reads when its size is set.
    keywords: '',
    keywordsBuf: wake.keywords,
    keywordsBufSize: new TextEncoder().encode(wake.keywords).length,
  })
  stream = spotter.createStream()
}
function hear(samples, sampleRate) {
  const floats = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i++) floats[i] = samples[i] / 32768
  stream.acceptWaveform(sampleRate, floats)
  while (spotter.isReady(stream)) {
    spotter.decode(stream)
    const result = spotter.getResult(stream)
    if (result.keyword !== '') {
      spotter.reset(stream)
      postMessage({ type: 'detected', label: result.keyword })
    }
  }
}
self.onmessage = (message) => {
  const data = message.data
  if (data.type === 'start') {
    start(data.base, data.wake).then(() => postMessage({ type: 'ready' }), failed)
  } else if (data.type === 'audio') {
    if (stream === undefined) return
    try {
      hear(data.samples, data.sampleRate)
    } catch (error) {
      failed(error)
    }
  } else if (data.type === 'reset') {
    if (stream !== undefined) spotter.reset(stream)
  }
}
`
