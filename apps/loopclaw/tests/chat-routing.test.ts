import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { MessageEvent } from 'loopzero-gateway'
import type { AgentOptions } from 'loopzero-sdk'
import { describe, expect, it } from 'vitest'

import { chatSessions } from '../src/sessions/chat-sessions.js'
import { readAgentRouter } from '../src/routing/routing-env.js'

function dir(persona: string): string {
  const d = mkdtempSync(join(tmpdir(), 'tc-route-'))
  mkdirSync(d, { recursive: true })
  writeFileSync(join(d, 'SOUL.md'), persona)
  return d
}

function event(sender: string): MessageEvent {
  return { id: 'm', platform: 'matrix', sender: { id: sender }, channel: { id: 'dm1', type: 'dm' }, text: 'hi', receivedAt: 0, matrix: { raw: null } } as unknown as MessageEvent
}

describe('agent routing in the chat path', () => {
  it('answers a bound peer with its own agent workspace and the owner with main', async () => {
    const main = dir('MAIN-PERSONA')
    const work = dir('WORK-PERSONA')
    const seen: AgentOptions[] = []
    const chat = chatSessions({
      env: { LOOPCLAW_WORKSPACE: main, LOOPCLAW_MODEL: 'anthropic/x', LOOPZERO_API_KEY: 'k', LOOPCLAW_AGENTS: `work=${work}`, LOOPCLAW_ROUTES: 'matrix:@peer=work' },
      getOrCreate: async (_id, options) => {
        seen.push(options)
        return { dispose: async () => undefined } as never
      },
      write: () => undefined,
    })
    const peer = await chat.sessions.lease(event('@peer'))
    const owner = await chat.sessions.lease(event('@owner'))
    expect(peer.agentId).not.toBe(owner.agentId)
    expect(seen[0]?.local?.cwd).toBe(work)
    expect(seen[1]?.local?.cwd).toBe(main)
    peer.release()
    owner.release()
  })

  it('refuses a route to an unconfigured agent', () => {
    expect(() => readAgentRouter({ LOOPCLAW_ROUTES: 'matrix:@p=ghost' }, '/w')).toThrow(/unconfigured agent/)
  })
})

describe("/think", () => {
  it("keeps the session agent and sends the new level, over the instance-wide one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "loopclaw-think-"));
    const opened: unknown[] = [];
    const sent: unknown[] = [];
    let disposed = 0;
    const { withAgent, turns } = chatSessions({
      env: { LOOPCLAW_MODEL: "openrouter/anthropic/x", OPENROUTER_API_KEY: "k", LOOPCLAW_WORKSPACE: dir, LOOPCLAW_THINKING: "low" },
      write: () => undefined,
      getOrCreate: async (_id, options) => {
        opened.push((options as { thinking?: unknown }).thinking);
        return {
          send: async (_message: unknown, sendOptions?: { model?: unknown }) => {
            sent.push(sendOptions?.model);
            return { wait: async () => ({ status: "finished" }) };
          },
          dispose: async () => void (disposed += 1),
        } as never;
      },
    });
    const event = { platform: "telegram", sender: { id: "u" }, channel: { type: "dm", id: "u" } } as unknown as MessageEvent;
    const turn = () => withAgent(event, async (lease) => { await lease.agent.send("hi"); lease.release(); });

    await turn();
    turns.control.setEffort(turns.keyOf(event), "high");
    await turn();

    expect(opened).toEqual(["low"]);
    expect(disposed).toBe(0);
    expect(sent).toEqual([
      { id: "openrouter/anthropic/x", params: [{ id: "thinking", value: "low" }] },
      { id: "openrouter/anthropic/x", params: [{ id: "thinking", value: "high" }] },
    ]);
  });

  // The SDK reopens a saved session on the model it saved, without the level (`Agent.resume` keeps
  // the persisted model), so a level reaches the provider only on each send (getloopscale/loopzero#56).
  async function sendsAfter(levels: readonly (string | undefined)[]): Promise<unknown[]> {
    const dir = mkdtempSync(join(tmpdir(), "loopclaw-think-send-"));
    const models: unknown[] = [];
    const { withAgent, turns } = chatSessions({
      env: { LOOPCLAW_MODEL: "openrouter/anthropic/x", OPENROUTER_API_KEY: "k", LOOPCLAW_WORKSPACE: dir },
      write: () => undefined,
      getOrCreate: async () =>
        ({
          send: async (_message: unknown, options?: { model?: unknown }) => {
            models.push(options?.model);
            return { wait: async () => ({ status: "finished" }) };
          },
          dispose: async () => undefined,
        }) as never,
    });
    const event = { platform: "telegram", sender: { id: "u" }, channel: { type: "dm", id: "u" } } as unknown as MessageEvent;
    for (const level of levels) {
      if (level !== undefined) turns.control.setEffort(turns.keyOf(event), level);
      await withAgent(event, async (lease) => {
        await lease.agent.send("hi");
        lease.release();
      });
    }
    return models;
  }

  it("sends the chosen level with every message of a reopened session", async () => {
    const models = await sendsAfter(["high"]);

    expect(models).toEqual([{ id: "openrouter/anthropic/x", params: [{ id: "thinking", value: "high" }] }]);
  });

  it("sends the model without a level once the level is off again", async () => {
    const models = await sendsAfter(["high", "off"]);

    expect(models[1]).toEqual({ id: "openrouter/anthropic/x" });
  });
});
