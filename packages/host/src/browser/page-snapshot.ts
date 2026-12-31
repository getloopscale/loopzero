import { parseDocument } from 'yaml'

/** A page as the browser tools showed it to an agent. */
export interface BrowserPage {
  readonly url: string
  /** The words of the page, one part to a line. */
  readonly text: string
  /** The cells of every table row as text, the header row included. */
  readonly rows: string[][]
}

const CELL = /^(?:cell|gridcell|columnheader|rowheader)\b/

/** The name in `cell "Out" [ref=e7]`: a JSON string between what the line is and its marks. */
function nameOf(line: string): string {
  const start = line.indexOf('"')
  const end = line.lastIndexOf('"')
  if (start === end) return ''
  const name = line.slice(start, end + 1)
  try {
    return String(JSON.parse(name))
  } catch {
    // A line cut in the middle of its name.
    return name.slice(1, -1)
  }
}

/** The snapshot is a YAML list: a line by itself, or a line with the words or the lines inside it. */
const entriesOf = (node: unknown): [line: string, inside: unknown][] =>
  Array.isArray(node)
    ? node.flatMap((one: unknown) =>
        typeof one === 'object' && one !== null
          ? Object.entries(one)
          : [[String(one), undefined] as [string, unknown]],
      )
    : []

/** The words of a part of a page. The name of a link or a cell repeats what is inside it. */
function wordsOf(line: string, inside: unknown): string[] {
  if (line.startsWith('/')) return []
  if (typeof inside === 'string' && inside !== '') return [inside]
  const within = entriesOf(inside).flatMap(([one, more]) => wordsOf(one, more))
  const name = nameOf(line)
  return within.length > 0 || name === '' ? within : [name]
}

function rowsOf(node: unknown): string[][] {
  return entriesOf(node).flatMap(([line, inside]) => {
    if (!/^row\b/.test(line)) return rowsOf(inside)
    const cells = entriesOf(inside).filter(([one]) => CELL.test(one))
    return [cells.map(([one, more]) => wordsOf(one, more).join(' '))]
  })
}

/**
 * Reads the page out of what a tool of `browserMcpServer` answered, so that code can work on its rows
 * where a model would copy them by hand. `undefined` when the answer shows no page.
 */
export function readBrowserPage(answer: string): BrowserPage | undefined {
  const url = /^- Page URL: (.+)$/m.exec(answer)?.[1]
  const after = answer.split(/^### Snapshot\n/m).at(1)
  if (url === undefined || after === undefined) return undefined
  const [snapshot = ''] = after.split(/^### /m)
  // A snapshot cut at a limit still gives what came before the cut. Words stay words: `1.10` is not
  // the number 1.1.
  const tree: unknown = parseDocument(snapshot, { schema: 'failsafe', logLevel: 'silent' }).toJS()
  return { url, text: wordsOf('page', tree).join('\n'), rows: rowsOf(tree) }
}
