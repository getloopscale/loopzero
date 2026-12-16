// The app's agents as one `Request` to `Response` function, for a server that already exists.
// Its own door because the handler scans the app directory and loads its modules through `tsx`:
// on `loopzero/server/agent` it put `tsx` and `esbuild` in the bundle of every consumer of the
// agent building blocks, LoopClaw's npm bundle among them.
export { createLoopZeroHandler } from '../agent/loopzero-handler.js'
export type {
  LoopZeroCallOptions,
  LoopZeroHandler,
  LoopZeroHandlerOptions,
  LoopZeroNodeCallOptions,
} from '../agent/loopzero-handler.js'
