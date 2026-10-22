import type { Plugin } from 'vite'

// mdast-util-gfm-autolink-literal@2.0.1 uses lookbehind, which Safari <16.4
// rejects while parsing the README chunk, even in folders without a README.
// Consume and restore the boundary instead. Keep it in the regex so rejected
// email candidates do not trigger a retry at every character of a long word.
// Exclude astral boundaries: upstream previous() checks UTF-16 code units and
// rejects them; consuming them could otherwise rewind a Unicode regex forever.
// https://github.com/syntax-tree/mdast-util-gfm-autolink-literal/issues/10
export function compatibleMarkdown(source: string): string {
  const replacements = [
    [String.raw`/(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu`,
      String.raw`/(^|(?![\u{10000}-\u{10FFFF}])[\s\p{P}\p{S}])([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu`],
    ['function findEmail(_, atext, label, match) {',
      'function findEmail(_, boundary, atext, label, match) {'],
    ['!previous(match, true)',
      '!previous({...match, index: match.index + boundary.length}, true)'],
    ["url: 'mailto:' + atext + '@' + label,\n    children: [{type: 'text', value: atext + '@' + label}]\n  }",
      "url: 'mailto:' + atext + '@' + label,\n    children: [{type: 'text', value: atext + '@' + label}]\n  }\n\n  return boundary ? [{type: 'text', value: boundary}, link] : link"],
  ]
  // Name only the email callback's return value, leaving URL handling intact.
  const emailStart = source.indexOf('function findEmail(')
  if (emailStart === -1) throw new Error('Markdown compatibility: email callback changed')
  source = source.slice(0, emailStart) + source.slice(emailStart).replace('  return {', '  const link = {')
  for (const [before, after] of replacements) {
    if (source.split(before).length !== 2) {
      throw new Error('Markdown compatibility: dependency changed; review Safari workaround')
    }
    source = source.replace(before, after)
  }
  return source
}

export function markdownCompatibility(): Plugin {
  return {
    name: 'markdown-safari-compatibility',
    enforce: 'pre',
    transform(source, id) {
      if (!id.replaceAll('\\', '/').endsWith('/mdast-util-gfm-autolink-literal/lib/index.js')) return
      return { code: compatibleMarkdown(source), map: null }
    },
  }
}
