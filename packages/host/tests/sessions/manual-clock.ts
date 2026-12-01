/**
 * A clock and timers the test moves by hand: `advance` runs every timer that falls due, in order,
 * and lets the promises they start settle before it returns.
 */
export function manualClock(start = 1_000_000) {
  let now = start
  let nextId = 1
  const pending = new Map<number, { at: number; run: () => void }>()
  const settle = async (): Promise<void> => {
    // Real file writes settle on the event loop's I/O phase: a few short real waits let them land.
    for (let round = 0; round < 10; round += 1)
      await new Promise((resolve) => setTimeout(resolve, 2))
  }
  return {
    now: () => now,
    timers: {
      set(run: () => void, delayMs: number): unknown {
        const id = nextId
        nextId += 1
        pending.set(id, { at: now + delayMs, run })
        return id
      },
      clear(handle: unknown): void {
        pending.delete(handle as number)
      },
    },
    pendingCount: () => pending.size,
    settle,
    async advance(ms: number): Promise<void> {
      const until = now + ms
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)
          .at(0)
        if (due === undefined) break
        pending.delete(due[0])
        now = Math.max(now, due[1].at)
        due[1].run()
        await settle()
      }
      now = until
      await settle()
    },
  }
}
