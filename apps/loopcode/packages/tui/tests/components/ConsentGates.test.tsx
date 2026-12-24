import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { render } from 'ink-testing-library'

import { InkInputProvider } from 'loopzero-tui'
import { HooksGate, TrustGate } from '../../src/components/ConsentGates.js'

const hook = {
  fingerprint: 'fp',
  event: 'PreToolUse',
  command: 'echo \u001b[31mhi',
  status: 'new' as const,
}

type Prompt = ReturnType<typeof render>

/** Sends `key` until `check` passes. A key sent before the list has the focus is lost. */
async function pressUntil({ stdin }: Prompt, key: string, check: () => void): Promise<void> {
  await vi.waitFor(
    () => {
      stdin.write(key)
      check()
    },
    { timeout: 4000 },
  )
}

async function pressEnter(prompt: Prompt, handler: Mock): Promise<void> {
  await pressUntil(prompt, '\r', () => expect(handler).toHaveBeenCalled())
}

/** Esc takes the focus away, so it is sent once, after the list has answered to the down arrow. */
async function pressEscape(prompt: Prompt): Promise<void> {
  await pressUntil(prompt, '\u001b[B', () =>
    expect(prompt.frames.some((frame) => frame.includes('❯ 2.'))).toBe(true),
  )
  prompt.stdin.write('\u001b')
}

/** Time for a call that must not happen to happen. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 50))

describe('consent gates render the framework prompts', () => {
  it('shows a hook command with its escape sequence escaped, plus warning and key hint', () => {
    const consent = { pendingHooks: [hook] } as never
    const { lastFrame } = render(
      <HooksGate consent={consent} pendingHooks={[hook]} setToast={vi.fn()} />,
    )
    const frame = lastFrame() ?? ''
    expect(frame).not.toContain('\u001b[31m')
    expect(frame).toMatch(/\\(x1b|u001b|e)/i)
    expect(frame).toContain('Approve only what you recognise')
    expect(frame).toContain('Esc to reject')
  })
})

describe('gate decisions', () => {
  it('toasts and does not close when the hook approval fails', async () => {
    const setToast = vi.fn()
    const approveHook = vi.fn().mockRejectedValue(new Error('disk full'))
    const consent = { approveHook, refuseHook: vi.fn(), pendingHooks: [hook] } as never
    const prompt = render(
      <InkInputProvider>
        <HooksGate consent={consent} pendingHooks={[hook]} setToast={setToast} />
      </InkInputProvider>,
    )
    await pressEnter(prompt, approveHook)
    await vi.waitFor(() => {
      expect(approveHook).toHaveBeenCalledWith('fp')
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'error', message: expect.stringContaining('disk full') }),
      )
    })
  })

  it('toasts when trust cannot be persisted', async () => {
    const setToast = vi.fn()
    const trust = vi.fn().mockRejectedValue(new Error('read-only'))
    const consent = { trust } as never
    const prompt = render(
      <InkInputProvider>
        <TrustGate
          consent={consent}
          SESSION={{} as never}
          setToast={setToast}
          setApprovalMode={vi.fn()}
          setEffort={vi.fn()}
          exit={vi.fn()}
        />
      </InkInputProvider>,
    )
    await pressEnter(prompt, trust)
    await vi.waitFor(() => {
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining('could not persist trust') }),
      )
    })
  })

  it('approves the hook on Enter without a toast', async () => {
    const setToast = vi.fn()
    const approveHook = vi.fn().mockResolvedValue(undefined)
    const consent = { approveHook, refuseHook: vi.fn(), pendingHooks: [hook] } as never
    const prompt = render(
      <InkInputProvider>
        <HooksGate consent={consent} pendingHooks={[hook]} setToast={setToast} />
      </InkInputProvider>,
    )
    await pressEnter(prompt, approveHook)
    await vi.waitFor(() => {
      expect(approveHook).toHaveBeenCalledWith('fp')
    })
    await settled()
    expect(setToast).not.toHaveBeenCalled()
  })

  it('persists trust on Enter, reloads the config and applies it without a toast', async () => {
    const setToast = vi.fn()
    const setApprovalMode = vi.fn()
    const setEffort = vi.fn()
    const trust = vi.fn().mockResolvedValue(undefined)
    const SESSION = {
      reloadConfig: vi.fn(),
      cfg: () => ({ approvalMode: 'auto-edit' }),
      effort: () => 'high',
    }
    const prompt = render(
      <InkInputProvider>
        <TrustGate
          consent={{ trust } as never}
          SESSION={SESSION as never}
          setToast={setToast}
          setApprovalMode={setApprovalMode}
          setEffort={setEffort}
          exit={vi.fn()}
        />
      </InkInputProvider>,
    )
    await pressEnter(prompt, trust)
    await vi.waitFor(() => {
      expect(trust).toHaveBeenCalledTimes(1)
      expect(SESSION.reloadConfig).toHaveBeenCalledTimes(1)
      expect(setApprovalMode).toHaveBeenCalledWith('auto-edit')
      expect(setEffort).toHaveBeenCalledWith('high')
    })
    await settled()
    expect(setToast).not.toHaveBeenCalled()
  })

  it('toasts when trust is granted but the settings cannot be reloaded', async () => {
    const setToast = vi.fn()
    const trust = vi.fn().mockResolvedValue(undefined)
    const SESSION = {
      reloadConfig: () => {
        throw new Error('bad json')
      },
      cfg: () => ({ approvalMode: 'suggest' }),
      effort: () => 'low',
    }
    const prompt = render(
      <InkInputProvider>
        <TrustGate
          consent={{ trust } as never}
          SESSION={SESSION as never}
          setToast={setToast}
          setApprovalMode={vi.fn()}
          setEffort={vi.fn()}
          exit={vi.fn()}
        />
      </InkInputProvider>,
    )
    await pressEnter(prompt, trust)
    await vi.waitFor(() => {
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'error', message: expect.stringContaining('bad json') }),
      )
    })
  })

  it('shows the warning before the key hint for a hook prompt', () => {
    const { lastFrame } = render(
      <HooksGate
        consent={{ pendingHooks: [hook] } as never}
        pendingHooks={[hook]}
        setToast={vi.fn()}
      />,
    )
    const frame = lastFrame() ?? ''
    expect(frame.indexOf('Approve only what you recognise')).toBeLessThan(
      frame.indexOf('Esc to reject'),
    )
  })

  it('refusing a hook with Esc calls refuseHook, not approveHook, and shows no toast', async () => {
    const setToast = vi.fn()
    const approveHook = vi.fn().mockResolvedValue(undefined)
    const refuseHook = vi.fn()
    const consent = { approveHook, refuseHook, pendingHooks: [hook] } as never
    const prompt = render(
      <InkInputProvider>
        <HooksGate consent={consent} pendingHooks={[hook]} setToast={setToast} />
      </InkInputProvider>,
    )
    await pressEscape(prompt)
    await vi.waitFor(() => {
      expect(refuseHook).toHaveBeenCalledWith('fp')
    })
    await settled()
    expect(approveHook).not.toHaveBeenCalled()
    expect(setToast).not.toHaveBeenCalled()
  })

  it('refusing trust with Esc quits without persisting trust or toasting', async () => {
    const setToast = vi.fn()
    const exit = vi.fn()
    const trust = vi.fn().mockResolvedValue(undefined)
    const prompt = render(
      <InkInputProvider>
        <TrustGate
          consent={{ trust } as never}
          SESSION={{ reloadConfig: vi.fn() } as never}
          setToast={setToast}
          setApprovalMode={vi.fn()}
          setEffort={vi.fn()}
          exit={exit}
        />
      </InkInputProvider>,
    )
    await pressEscape(prompt)
    await vi.waitFor(() => {
      expect(exit).toHaveBeenCalledTimes(1)
    })
    await settled()
    expect(trust).not.toHaveBeenCalled()
    expect(setToast).not.toHaveBeenCalled()
  })

  it('labels the refusals so the outcome is clear before choosing', () => {
    const hooks = render(
      <HooksGate consent={{} as never} pendingHooks={[hook]} setToast={vi.fn()} />,
    )
    expect(hooks.lastFrame()).toContain('No, leave it inert')
    const trust = render(
      <TrustGate
        consent={{} as never}
        SESSION={{} as never}
        setToast={vi.fn()}
        setApprovalMode={vi.fn()}
        setEffort={vi.fn()}
        exit={vi.fn()}
      />,
    )
    expect(trust.lastFrame()).toContain('No, quit')
  })

  it('shows the trust warning before its key hint', () => {
    const { lastFrame } = render(
      <TrustGate
        consent={{} as never}
        SESSION={{} as never}
        setToast={vi.fn()}
        setApprovalMode={vi.fn()}
        setEffort={vi.fn()}
        exit={vi.fn()}
      />,
    )
    const frame = lastFrame() ?? ''
    expect(frame).toContain('Do you trust the files in this folder?')
    expect(frame.indexOf('Do you trust the files in this folder?')).toBeLessThan(
      frame.indexOf('Esc to reject'),
    )
  })
})
