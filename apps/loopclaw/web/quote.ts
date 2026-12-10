/** `source` as a Markdown quote, each line behind `> `, then a blank line for the answer (#74). */
export function quoteMarkdown(source: string): string {
  const lines = source.replace(/\s+$/, '').split('\n')
  return `${lines.map((line) => (line === '' ? '>' : `> ${line}`)).join('\n')}\n\n`
}
