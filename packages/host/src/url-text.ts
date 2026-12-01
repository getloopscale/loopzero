/**
 * `text` without the slashes it ends with (`https://host/api//` becomes `https://host/api`).
 * A loop rather than `/\/+$/`, whose backtracking is quadratic on a long run of slashes.
 */
export function withoutTrailingSlashes(text: string): string {
  let end = text.length
  while (end > 0 && text[end - 1] === '/') end -= 1
  return text.slice(0, end)
}

/** `path` without its query string: everything from the first `?` on is dropped. */
export function withoutQuery(path: string): string {
  const question = path.indexOf('?')
  return question === -1 ? path : path.slice(0, question)
}
