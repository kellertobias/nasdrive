import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'acorn'
import { compatibleMarkdown } from '../build/markdown-compat.ts'

const entry = import.meta.resolve('mdast-util-gfm-autolink-literal')
const original = await readFile(new URL('./lib/index.js', entry), 'utf8')
const patched = compatibleMarkdown(original)
// Resolve imports before loading the transformed dependency from memory.
const resolved = patched.replace(/^import (.+) from '([^']+)'/gm, (_, clause, specifier) =>
  `import ${clause} from '${import.meta.resolve(specifier)}'`)
const { gfmAutolinkLiteralFromMarkdown: compatible } = await import(
  `data:text/javascript;base64,${Buffer.from(resolved).toString('base64')}`
)
const { gfmAutolinkLiteralFromMarkdown: baseline } = await import(entry)

function transformed(factory, value) {
  const tree = {type: 'root', children: [{type: 'paragraph', children: [{type: 'text', value}]}]}
  factory().transforms[0](tree)
  // Boundary text can be split into adjacent nodes; normalize for comparison.
  const children = tree.children[0].children
  return children.reduce((result, node) => {
    if (node.type === 'text' && result.at(-1)?.type === 'text') result.at(-1).value += node.value
    else result.push(node)
    return result
  }, [])
}

function assertNoLookbehind(source) {
  const ast = parse(source, {ecmaVersion: 'latest', sourceType: 'module'})
  function visit(node) {
    if (!node || typeof node !== 'object') return
    if (node.regex) assert.doesNotMatch(node.regex.pattern, /\(\?<([=!])/, 'Safari-incompatible regex literal')
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit)
      else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(ast)
}

test('detects the original Safari crash and removes unsupported regex syntax', () => {
  assert.throws(() => assertNoLookbehind(original), /Safari-incompatible/)
  assertNoLookbehind(patched)
})

test('keeps email links, Unicode boundaries, slash exclusions and URL behavior', () => {
  const values = [
    'hello@example.com', 'Contact hello@example.com today',
    'a@b.com,c@d.com', '(hello@example.com)', '/hello@example.com',
    'https://example.com/hello@example.com', 'www.example.com',
    'one+two@example.com', 'hello@example.com1', 'a@b.com_ test',
  ]
  for (const boundary of ['', ' ', '\t', '\n', ',', '.', '-', '+', '/', ':', '—', '€', '💡', 'ä', '漢', 'a', '_', '\ud800', '\udc00']) {
    for (const email of ['hello@example.com', '-x@y.com', 'a@b.com,c@d.com', 'a@b.com+c@d.com', 'a@b.com1', 'a@b.com-']) {
      values.push(`${boundary}${email}`, `before${boundary}${email} after`)
    }
  }
  for (const value of values) assert.deepEqual(transformed(compatible, value), transformed(baseline, value), value)
  assert.equal(transformed(compatible, 'hello@example.com')[0].url, 'mailto:hello@example.com')
})

test('fails visibly when upstream source changes', () => {
  assert.throws(() => compatibleMarkdown(original.replace('function findEmail(', 'function renamed(')), /callback changed/)
  assert.throws(() => compatibleMarkdown(patched), /dependency changed/)
})

test('long rejected email candidate remains bounded', () => {
  const value = 'ä' + 'a'.repeat(100_000) + '@example.com'
  assert.deepEqual(transformed(compatible, value), [{type: 'text', value}])
})

test('every emitted production chunk is free of lookbehind regex literals', async () => {
  const dir = new URL('../dist/assets/', import.meta.url)
  const files = (await readdir(dir)).filter(name => name.endsWith('.js'))
  assert.ok(files.some(name => name.startsWith('DirectoryReadme-')))
  for (const file of files) assertNoLookbehind(await readFile(new URL(file, dir), 'utf8'))
})
