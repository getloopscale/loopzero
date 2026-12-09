/** One memory as the store lists it. */
export interface DreamMemoryEntry {
  readonly id: string
  readonly text: string
}

/** The long-term memory a dream reads and adds to. */
export interface DreamingMemory {
  list(): Promise<readonly DreamMemoryEntry[]>
  /** Save one memory and resolve the id `remove` takes. */
  add(text: string): Promise<string>
  /** Resolves `false` when no memory has that id (removed by hand since). */
  remove(id: string): Promise<boolean>
}
