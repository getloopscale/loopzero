const FIRST_DELAY_MS = 100
const MAX_DELAY_MS = 2_000

/**
 * Runs `write` until it resolves, waiting a little longer after each failure. Rejects with the last
 * error once the next try would start at `until` or later, or at once when `isFinal` says that
 * another try cannot help. `write` runs at least once.
 *
 * A write can be committed and still reject, when only its reply was lost, so it has to be safe to
 * repeat.
 */
export async function retryUntil<T>(
  until: Date,
  write: () => Promise<T>,
  isFinal: (err: unknown) => boolean,
): Promise<T> {
  for (let delay = FIRST_DELAY_MS; ; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
    try {
      return await write()
    } catch (err) {
      if (isFinal(err) || Date.now() + delay >= until.getTime()) throw err
    }
    await new Promise((resolve) => setTimeout(resolve, delay))
  }
}
