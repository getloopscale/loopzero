/** A message in one line, for the list: its words, without the Markdown around them. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/^\s*(?:(?:[-*+>]|#{1,6}|\d+\.)\s+)+/gm, '')
    .replace(/\*+|`+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
