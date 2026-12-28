import { Table } from 'loopzero-ui/table'

import { WEBCHAT_SANDBOX_PATH } from '../src/webchat/paths.js'
import type { Widget } from '../src/canvas/widget-schema.js'

/** One widget, drawn as plain elements: every string is a React text child, so none is parsed as HTML; the `html` kind is the one exception, a sandboxed iframe. */
export function WidgetView({ widget }: { readonly widget: Widget }) {
  const title = widget.title === undefined ? null : <h3>{widget.title}</h3>
  switch (widget.kind) {
    case 'text':
      return (
        <section data-widget="text">
          {title}
          <p>{widget.body}</p>
        </section>
      )
    case 'list':
      return (
        <section data-widget="list">
          {title}
          <ul>
            {widget.items.map((item, index) => (
              <li key={index}>{item}</li>
            ))}
          </ul>
        </section>
      )
    case 'table':
      return (
        <section data-widget="table">
          {title}
          <Table.Container>
            <Table>
              <Table.Header>
                <Table.Row>
                  {widget.columns.map((column, index) => (
                    <Table.HeaderCell key={index}>{column}</Table.HeaderCell>
                  ))}
                </Table.Row>
              </Table.Header>
              <Table.Body>
                {widget.rows.map((row, r) => (
                  <Table.Row key={r}>
                    {row.map((cell, c) => (
                      <Table.Cell key={c}>{cell}</Table.Cell>
                    ))}
                  </Table.Row>
                ))}
              </Table.Body>
            </Table>
          </Table.Container>
        </section>
      )
    case 'html':
      return (
        <section data-widget="html">
          {title}
          <iframe
            title={widget.title ?? 'widget'}
            src={WEBCHAT_SANDBOX_PATH}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            onLoad={(event) => event.currentTarget.contentWindow?.postMessage(widget.html, '*')}
            style={{ width: '100%', height: 240, border: '1px solid #8884' }}
          />
        </section>
      )
    case 'metric':
      return (
        <section data-widget="metric">
          {title}
          <span>{widget.label}</span> <strong>{widget.value}</strong>
        </section>
      )
  }
}
