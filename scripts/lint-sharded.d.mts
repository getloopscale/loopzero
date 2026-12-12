export const LINTABLE: RegExp
export const MAX_FILES_PER_SHARD: number
export function lintableFiles(listed: string, exists: (path: string) => boolean): string[]
export function planShards(files: Iterable<string>, max?: number): string[][]
export function isOomAbort(r: { status: number | null; signal: string | null }): boolean
export function lintShard(
  shard: string[],
  run: (files: string[]) => { status: number | null; signal: string | null },
): boolean
export function selectPart<T>(shards: T[], index: number, count: number): T[]
export function readPart(argv: readonly string[]): {
  part: { index: number; count: number }
  rest: string[]
}
export function heapMb(env: Record<string, string | undefined>): number
