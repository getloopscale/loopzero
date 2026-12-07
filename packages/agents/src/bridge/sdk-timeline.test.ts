import { describe, expect, it } from 'vitest'

import type { AgentStreamEvent } from './agent-stream-events.js'
import {
  createToolSeen,
  flushPendingToolResults,
  type SdkTimelineEvent,
  translateTimelineEvent,
} from './sdk-timeline.js'

/**
 * The shapes below are the shipped SDK's, as tool-failure-wire.test.ts reads them out of
 * `loopzero-sdk@4.52.1`: `buildToolUseRunning`, the `tool-call-started` and `tool-call-completed`
 * deltas, then `buildToolUseCompleted`, always in that order for one call.
 */
const ARGS = { orderId: '4821' }

function running(callId: string, name: string): SdkTimelineEvent {
  return {
    kind: 'message',
    message: {
      type: 'tool_call',
      agent_id: 'a',
      run_id: 'r',
      call_id: callId,
      name,
      status: 'running',
      args: ARGS,
    },
  } as unknown as SdkTimelineEvent
}

function started(callId: string, name: string): SdkTimelineEvent {
  return {
    kind: 'delta',
    update: {
      type: 'tool-call-started',
      callId,
      toolCall: { callId, name, args: ARGS },
      modelCallId: callId,
    },
  } as unknown as SdkTimelineEvent
}

function completedDelta(callId: string, name: string, result: string): SdkTimelineEvent {
  return {
    kind: 'delta',
    update: {
      type: 'tool-call-completed',
      callId,
      toolCall: { callId, name, args: ARGS, result },
      modelCallId: callId,
    },
  } as unknown as SdkTimelineEvent
}

function completedMessage(callId: string, name: string, stdout: string): SdkTimelineEvent {
  return {
    kind: 'message',
    message: {
      type: 'tool_call',
      agent_id: 'a',
      run_id: 'r',
      call_id: callId,
      name,
      status: 'completed',
      args: ARGS,
      result: { stdout, stderr: '', exitCode: 0 },
    },
  } as unknown as SdkTimelineEvent
}

function translateAll(timeline: readonly SdkTimelineEvent[]): AgentStreamEvent[] {
  const seen = createToolSeen()
  const out = timeline.flatMap((ev) => translateTimelineEvent(ev, 'run-1', seen))
  return [...out, ...flushPendingToolResults(seen)]
}

function toolOrder(events: readonly AgentStreamEvent[]): string[] {
  return events
    .filter((e) => e.type === 'tool_call' || e.type === 'tool_result')
    .map((e) => `${e.type} ${'toolName' in e ? e.toolName : ''}`)
}

describe('a tool result reaches the stream before the next tool call', () => {
  it('emits the result of a call once both reports arrived, ahead of the next call', () => {
    const events = translateAll([
      running('call-a', 'lookup_order'),
      started('call-a', 'lookup_order'),
      completedDelta('call-a', 'lookup_order', '{"amount":129}'),
      completedMessage('call-a', 'lookup_order', '{"amount":129}'),
      running('call-b', 'issue_refund'),
      started('call-b', 'issue_refund'),
    ])

    expect(toolOrder(events)).toEqual([
      'tool_call lookup_order',
      'tool_result lookup_order',
      'tool_call issue_refund',
    ])
  })

  it('emits the released result while the timeline is still open, not only when it ends', () => {
    const seen = createToolSeen()
    const translate = (ev: SdkTimelineEvent): AgentStreamEvent[] =>
      translateTimelineEvent(ev, 'run-1', seen)
    translate(running('call-a', 'lookup_order'))
    translate(started('call-a', 'lookup_order'))
    expect(translate(completedDelta('call-a', 'lookup_order', 'ok'))).toEqual([])

    const second = translate(completedMessage('call-a', 'lookup_order', 'ok'))

    expect(second.map((e) => e.type)).toEqual(['tool_result'])
    expect(flushPendingToolResults(seen)).toEqual([])
  })
})
