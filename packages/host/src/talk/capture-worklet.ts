/** Where the talk routes serve the capture worklet, under their base path. */
export const CAPTURE_WORKLET_FILE = 'capture-worklet.js'

/** The processor name the worklet registers and `loopzero-host/talk-capture` instantiates. */
export const CAPTURE_PROCESSOR_NAME = 'loopzero-talk-capture'

/**
 * The audio worklet that copies the microphone's first channel to the main thread in blocks of
 * 2048 samples. Served by the routes from the page's own origin, because a page whose policy is
 * `default-src 'self'` may not load a worklet from a `blob:` or `data:` URL.
 */
export const CAPTURE_WORKLET_JS = `class TalkCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(2048)
    this.filled = 0
  }
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      let offset = 0
      while (offset < channel.length) {
        const take = Math.min(channel.length - offset, this.block.length - this.filled)
        this.block.set(channel.subarray(offset, offset + take), this.filled)
        this.filled += take
        offset += take
        if (this.filled === this.block.length) {
          this.port.postMessage(this.block)
          this.block = new Float32Array(2048)
          this.filled = 0
        }
      }
    }
    return true
  }
}
registerProcessor('${CAPTURE_PROCESSOR_NAME}', TalkCapture)
`
