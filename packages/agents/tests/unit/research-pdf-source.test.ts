import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterEach, describe, expect, it } from 'vitest'

import { createWebSourceReader, ResearchSourceError } from '../../src/research/web-source-reader.js'

const PUBLIC_LOOKUP = () => Promise.resolve([{ address: '93.184.216.34', family: 4 }])

/**
 * A one-page PDF whose page shows `lines` in Helvetica, with a correct cross-reference table, so a
 * real PDF engine reads it as it would a downloaded report.
 */
function onePagePdf(lines: readonly string[]): Buffer {
  const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`)
  const content = [
    'BT',
    '/F1 12 Tf',
    '72 720 Td',
    '14 TL',
    ...lines.map((line) => `(${escape(line)}) Tj T*`),
    'ET',
  ].join('\n')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${String(Buffer.byteLength(content, 'latin1'))} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`
  body += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

let server: Server | undefined
afterEach(async () => {
  await new Promise<void>((resolve) => {
    if (server === undefined) resolve()
    else server.close(() => resolve())
  })
  server = undefined
})

async function serve(type: string, body: Buffer): Promise<typeof fetch> {
  server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': type })
    response.end(body)
  })
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return ((input: RequestInfo | URL, init?: RequestInit) =>
    fetch(
      `http://127.0.0.1:${String(port)}${new URL(String(input)).pathname}`,
      init,
    )) as typeof fetch
}

describe('createWebSourceReader on a PDF', () => {
  it('reads the text of a PDF source through the extraction read_pdf uses', async () => {
    const fetchImpl = await serve(
      'application/pdf',
      onePagePdf([
        'The Varnholt light was first lit in 1874.',
        'Its first keeper was Ilse Brandvik.',
      ]),
    )
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP })

    const page = await read(
      'https://reports.example.org/varnholt.pdf',
      new AbortController().signal,
    )

    expect(page.text).toContain('The Varnholt light was first lit in 1874.')
    expect(page.text).toContain('Its first keeper was Ilse Brandvik.')
  })

  it('reads a PDF served as application/octet-stream by its magic bytes', async () => {
    const fetchImpl = await serve(
      'application/octet-stream',
      onePagePdf(['Served without a PDF content type.']),
    )
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP })

    const page = await read('https://reports.example.org/download', new AbortController().signal)

    expect(page.text).toContain('Served without a PDF content type.')
  })

  it('refuses a PDF larger than maxPdfBytes rather than parse a cut file', async () => {
    const fetchImpl = await serve('application/pdf', onePagePdf(['Too long to keep whole.']))
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP, maxPdfBytes: 100 })

    const reading = read('https://reports.example.org/big.pdf', new AbortController().signal)

    await expect(reading).rejects.toBeInstanceOf(ResearchSourceError)
    await expect(reading).rejects.toThrow('larger than 100 bytes')
  })

  it('refuses a body served as a PDF that is not one', async () => {
    const fetchImpl = await serve('application/pdf', Buffer.from('<html>login</html>'))
    const read = createWebSourceReader({ fetchImpl, lookup: PUBLIC_LOOKUP })

    await expect(
      read('https://reports.example.org/fake.pdf', new AbortController().signal),
    ).rejects.toThrow('not a PDF')
  })

  it('reports an engine failure as a ResearchSourceError naming read_pdf’s error', async () => {
    const fetchImpl = await serve('application/pdf', onePagePdf(['Anything.']))
    const read = createWebSourceReader({
      fetchImpl,
      lookup: PUBLIC_LOOKUP,
      extractPdfText: () => Promise.reject(new Error('engine exploded')),
    })

    await expect(
      read('https://reports.example.org/x.pdf', new AbortController().signal),
    ).rejects.toThrow('the PDF text cannot be read (pdf_unreadable: engine exploded)')
  })
})
