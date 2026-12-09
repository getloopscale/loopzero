import type { DreamingMemory } from './memory.js'
import type { DreamCandidate } from './phases.js'
import type { DreamPromotion } from './report.js'

/** Save `candidate`, then remove the memories it replaces; the promotion records what was removed. */
export async function saveCandidate(
  memory: DreamingMemory,
  { replaces, ...candidate }: DreamCandidate,
): Promise<DreamPromotion> {
  const memoryId = await memory.add(candidate.text)
  const replaced: { memoryId: string; text: string }[] = []
  for (const old of replaces ?? [])
    if (await memory.remove(old.id)) replaced.push({ memoryId: old.id, text: old.text })
  return { ...candidate, memoryId, ...(replaced.length === 0 ? {} : { replaced }) }
}

/** What a preview would save: no id, and the memories it would replace. */
export function previewPromotion({ replaces, ...candidate }: DreamCandidate): DreamPromotion {
  return {
    ...candidate,
    memoryId: '',
    ...(replaces === undefined
      ? {}
      : { replaced: replaces.map((old) => ({ memoryId: old.id, text: old.text })) }),
  }
}

/** Remove what a run saved and save again what it replaced; counts both. */
export async function undoPromotions(
  memory: DreamingMemory,
  promoted: readonly DreamPromotion[],
): Promise<{ removed: number; restored: number }> {
  let removed = 0
  let restored = 0
  for (const entry of promoted) {
    if (await memory.remove(entry.memoryId)) removed++
    for (const old of entry.replaced ?? []) {
      await memory.add(old.text)
      restored++
    }
  }
  return { removed, restored }
}
