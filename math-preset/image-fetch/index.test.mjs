// Tests for image-fetch: an inbound QQ picture must land on disk with an
// extension that matches its real bytes.
//
// Why this matters: DSH's read_image validates the extension against the magic
// bytes and refuses a mismatch, so saving QQ's `.png` name for a JPEG body made
// the model spend ~7 extra steps per picture turn on renames/re-encodes before
// it could read the student's homework at all (measured 2026-10-13).
//
// Run: node index.test.mjs
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from './index.js'

let pass = 0
let fail = 0
const check = (name, actual, expected) => {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  const ok = a === e
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) console.log(`       expected ${e}\n       actual   ${a}`)
}
const checkTrue = (name, actual) => check(name, !!actual, true)

/** Capture the tool definition the plugin registers. */
const loadTool = (config) => {
  let def
  apply({ tools: { register: (d) => { def = d } } }, config)
  return def
}

/** A JPEG body (FF D8 FF ... JFIF) served under a .png name, as QQ's CDN does. */
const JPEG_BYTES = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
  Buffer.from('fake jpeg payload'),
])
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake png payload'),
])

const stubFetch = (bytes, contentType) => {
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    headers: new Map([['content-length', String(bytes.length)], ['content-type', contentType]]),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
  })
}

const tmp = await mkdtemp(join(tmpdir(), 'image-fetch-test-'))
try {
  console.log('-- extension follows the real bytes --')
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    stubFetch(JPEG_BYTES, 'image/png')
    const out = await tool.execute({ url: 'https://example.com/a.png', filename: '1791870552763-F9AD2476.png' }, {})
    check('fetch succeeded', out.ok, true)
    checkTrue('saved as .jpg, not the .png QQ claimed', String(out.path).endsWith('.jpg'))
    checkTrue('QQ name stem is preserved', String(out.path).includes('1791870552763-F9AD2476'))
    checkTrue('file exists on disk', existsSync(out.path))
    check('bytes written unchanged', (await readFile(out.path)).length, JPEG_BYTES.length)
    check('reported byte count', out.bytes, JPEG_BYTES.length)
  }
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    stubFetch(PNG_BYTES, 'image/jpeg')
    const out = await tool.execute({ url: 'https://example.com/a.jpg', filename: 'homework.jpg' }, {})
    checkTrue('sniffed format beats a wrong content-type too', String(out.path).endsWith('.png'))
    checkTrue('stem kept for the sniffed case', String(out.path).includes('homework'))
  }
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    stubFetch(JPEG_BYTES, 'image/jpeg')
    const out = await tool.execute({ url: 'https://example.com/noext', filename: 'photo' }, {})
    checkTrue('name without an extension gets the sniffed one', String(out.path).endsWith('.jpg'))
  }
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    stubFetch(JPEG_BYTES, 'image/jpeg')
    const out = await tool.execute({ url: 'https://example.com/x', filename: 'a.b.c' }, {})
    checkTrue('only the last extension is replaced', String(out.path).endsWith('a.b.jpg'))
  }

  console.log('-- output directory --')
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    stubFetch(JPEG_BYTES, 'image/jpeg')
    const out = await tool.execute({ url: 'https://example.com/x', filename: 'p.png' }, {})
    checkTrue('relative dir resolves against the configured cwd (not process.cwd())', String(out.path).startsWith(join(tmp, 'qq-images')))
  }
  {
    const tool = loadTool({ dir: join(tmp, 'abs-images'), cwd: join(tmp, 'ignored') })
    stubFetch(JPEG_BYTES, 'image/jpeg')
    const out = await tool.execute({ url: 'https://example.com/x', filename: 'p.png' }, {})
    checkTrue('absolute dir wins over cwd', String(out.path).startsWith(join(tmp, 'abs-images')))
  }
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    stubFetch(JPEG_BYTES, 'image/jpeg')
    const out = await tool.execute({ url: 'https://example.com/x', filename: '../../etc/passwd' }, {})
    checkTrue('path traversal in filename cannot escape the dir', String(out.path).startsWith(join(tmp, 'qq-images')))
  }

  console.log('-- failure paths --')
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    globalThis.fetch = async () => ({ ok: false, status: 404, headers: new Map() })
    const out = await tool.execute({ url: 'https://example.com/gone.png' }, {})
    check('expired URL reports ok=false', out.ok, false)
    checkTrue('reason mentions HTTP 404', String(out.reason).includes('404'))
  }
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    const out = await tool.execute({ url: 'not-a-url' }, {})
    check('invalid URL rejected', out.ok, false)
  }
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    const out = await tool.execute({ url: 'ftp://example.com/a.png' }, {})
    check('non-http protocol rejected', out.ok, false)
  }

  console.log('-- render text --')
  {
    const tool = loadTool({ dir: 'qq-images', cwd: tmp })
    const rendered = tool.output.render({}, { ok: true, path: 'D:/x/a.jpg', bytes: 12 })
    checkTrue('render tells the model to call read_image', JSON.stringify(rendered).includes('read_image'))
    const failed = tool.output.render({}, { ok: false, reason: 'HTTP 404' })
    checkTrue('render surfaces the failure reason', JSON.stringify(failed).includes('HTTP 404'))
  }
} finally {
  await rm(tmp, { recursive: true, force: true })
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
