/**
 * Wrap untrusted text (a conversation message, a stored record) in a named tag for a model prompt.
 * A closing tag of the same name inside the text, in any case, is escaped to `&lt;/`, so the text
 * cannot end its frame early and pass the rest off as the prompt's own words; attribute values are
 * escaped too and kept on one line. This is the framing `frameUntrusted` of `loopzero-gateway-agent`
 * applies to e-mail and webhooks, kept here because this package does not depend on the gateways.
 */
const TAG_NAME = /^[A-Za-z][A-Za-z0-9_-]*$/

export function frameUntrustedText(
  tag: string,
  body: string,
  attributes: Readonly<Record<string, string>> = {},
): string {
  if (!TAG_NAME.test(tag))
    throw new TypeError(`frameUntrustedText: invalid tag name ${JSON.stringify(tag)}`)
  let attrs = ''
  for (const [name, value] of Object.entries(attributes)) {
    if (!TAG_NAME.test(name)) {
      throw new TypeError(`frameUntrustedText: invalid attribute name ${JSON.stringify(name)}`)
    }
    attrs += ` ${name}="${escapeAttribute(value)}"`
  }
  // eslint-disable-next-line security/detect-non-literal-regexp -- `tag` matched TAG_NAME above
  const closing = new RegExp(`</(?=${tag}(?![A-Za-z0-9_-]))`, 'gi')
  return `<${tag}${attrs}>\n${body.replace(closing, '&lt;/')}\n</${tag}>`
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/[\r\n]+/g, ' ')
}
