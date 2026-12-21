/**
 * An observability adapter that keeps every span it ends in a trace store and hands it on to the
 * adapter it wraps unchanged, so the exporter receives what it received before.
 */
import type {
  ObservabilityAdapter,
  SpanAttributes,
  SpanContextInput,
  SpanHandle,
} from '../observability/adapters/types.js'
import { createLogger } from '../observability/logger.js'
import { newSpanId } from '../observability/trace-context-propagation.js'

import type { StoredSpan, TraceStore } from './trace-store.js'

const log = createLogger({ context: { scope: 'loopzero:trace-store' } })

const NOOP_SPAN: SpanHandle = {
  setAttribute: () => undefined,
  setStatus: () => undefined,
  end: () => undefined,
}

/** What the run observer needs when no exporter is configured but a trace store is. */
const NOOP_ADAPTER: ObservabilityAdapter = {
  name: 'noop',
  startSpan: () => NOOP_SPAN,
  counter: () => undefined,
  histogram: () => undefined,
  log: () => undefined,
  flush: () => Promise.resolve(),
  shutdown: () => Promise.resolve(),
}

function recordedSpan(
  name: string,
  attributes: SpanAttributes | undefined,
  context: SpanContextInput & { readonly traceId: string },
  inner: SpanHandle,
  store: TraceStore,
): SpanHandle {
  const startedAt = Date.now()
  const kept: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(attributes ?? {}))
    if (value !== undefined) kept[key] = value
  let status: StoredSpan['status'] = 'unset'
  let statusMessage: string | undefined
  let ended = false
  return {
    setAttribute(key, value) {
      kept[key] = value
      inner.setAttribute(key, value)
    },
    setStatus(next, message) {
      status = next
      statusMessage = message
      inner.setStatus(next, message)
    },
    end() {
      inner.end()
      if (ended) return
      ended = true
      const span: StoredSpan = {
        traceId: context.traceId,
        // A span the caller gave no id still needs one in the store; the exporter keeps its own.
        spanId: context.spanId ?? newSpanId(),
        ...(context.parentSpanId === undefined ? {} : { parentSpanId: context.parentSpanId }),
        name,
        startedAt,
        endedAt: Date.now(),
        status,
        ...(statusMessage === undefined ? {} : { statusMessage }),
        attributes: { ...kept },
      }
      // Called inside a promise, so a store that throws instead of rejecting cannot end the run.
      void Promise.resolve()
        .then(() => store.recordSpan(span))
        .catch((error: unknown) => {
          log.error('the trace store refused a span, so this run is kept without it', {
            traceId: span.traceId,
            span: name,
            reason: error instanceof Error ? error.message : String(error),
          })
        })
    },
  }
}

/** `adapter`, or no exporter at all, with every span of a trace also kept in `store`. */
export function recordingAdapter(
  adapter: ObservabilityAdapter | undefined,
  store: TraceStore,
): ObservabilityAdapter {
  const inner = adapter ?? NOOP_ADAPTER
  return {
    name: inner.name,
    startSpan(name, attributes, context) {
      const span = inner.startSpan(name, attributes, context)
      return context === undefined ? span : recordedSpan(name, attributes, context, span, store)
    },
    counter(name, value, attributes) {
      inner.counter(name, value, attributes)
    },
    histogram(name, value, attributes) {
      inner.histogram(name, value, attributes)
    },
    log(level, message, attributes) {
      inner.log(level, message, attributes)
    },
    flush: () => inner.flush(),
    shutdown: () => inner.shutdown(),
  }
}
