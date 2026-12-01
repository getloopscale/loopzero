import { createWorkerHub } from 'loopzero-agents/control'
import { describe, expect, it } from 'vitest'

import { readAgentWorkers } from '../src/routing/agent-workers.js'
import { workerHubFor, workerPlacements } from '../src/sessions/worker-sessions.js'

describe('LOOPCLAW_AGENT_WORKERS', () => {
  it('places each listed agent on its worker, with the model after @ when one is given', () => {
    const placements = readAgentWorkers({ LOOPCLAW_AGENT_WORKERS: 'main=gpu-box, work=laptop@ollama/qwen2.5:0.5b' })
    expect([...placements]).toEqual([
      ['main', { worker: 'gpu-box' }],
      ['work', { worker: 'laptop', model: 'ollama/qwen2.5:0.5b' }],
    ])
  })

  it('places nothing when unset or blank', () => {
    expect(readAgentWorkers({}).size).toBe(0)
    expect(readAgentWorkers({ LOOPCLAW_AGENT_WORKERS: '  ' }).size).toBe(0)
  })

  it.each(['main', '=gpu-box', 'main=', 'main=gpu-box@', 'bad id=gpu-box', 'main=a,main=b'])(
    'refuses the start for %j, naming the variable',
    (value) => {
      expect(() => readAgentWorkers({ LOOPCLAW_AGENT_WORKERS: value })).toThrow(/LOOPCLAW_AGENT_WORKERS/)
    },
  )

  it('refuses a placement without paired workers, since there is no hub to send the turn to', () => {
    expect(() => workerPlacements({ LOOPCLAW_AGENT_WORKERS: 'main=gpu-box' }, undefined)).toThrow(
      /LOOPCLAW_CONTROL_TOKEN and LOOPCLAW_STATE_DIR/,
    )
    expect(workerHubFor({ LOOPCLAW_AGENT_WORKERS: 'main=gpu-box' }, undefined, '/state', () => undefined)).toBeUndefined()
    expect(workerHubFor({ LOOPCLAW_AGENT_WORKERS: 'main=gpu-box' }, 'token', undefined, () => undefined)).toBeUndefined()
  })

  it('refuses a placement of an agent the instance does not have', () => {
    expect(() => workerPlacements({ LOOPCLAW_AGENT_WORKERS: 'ghost=gpu-box' }, createWorkerHub())).toThrow(/agent ghost/)
    expect(
      workerPlacements({ LOOPCLAW_AGENT_WORKERS: 'work=gpu-box', LOOPCLAW_AGENTS: 'work=/abs/work' }, createWorkerHub()).get('work'),
    ).toEqual({ worker: 'gpu-box' })
  })
})
