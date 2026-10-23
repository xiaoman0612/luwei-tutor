// Standalone test for the image-fetch plugin: capture the tool definition via a
// stub ctx, then execute it against a real remote image and a deliberately bad
// URL. Verifies the download path, magic-byte sniffing and error strings before
// the plugin is ever mounted in a live agent.
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const profileReq = createRequire('C:\\Users\\<you>\\.dsh\\profiles\\qqbot\\package.json')

// Resolve the plugin's bare import the same way the profile would.
const shim = { '@deepseek-ai/dsh-tools': profileReq.resolve('@deepseek-ai/dsh-tools') }

const pluginUrl = pathToFileURL('D:\\ds workpart\\math-preset\\image-fetch\\index.js').href
const mod = await import(pluginUrl)
console.log(`plugin: name=${mod.name} inject=${JSON.stringify(mod.inject)}`)

let captured
const ctx = {
  tools: {
    register(def) {
      captured = def
      return () => {}
    },
  },
}

// The plugin imports '@deepseek-ai/dsh-tools' by bare specifier; when loaded from
// the workspace that will not resolve, so surface the failure clearly.
try {
  mod.apply(ctx, { cwd: 'D:\\ds workpart', dir: 'qq-images' })
} catch (err) {
  console.log(`RESULT: FAIL — apply() threw: ${err.message}`)
  console.log(`hint: bare import resolution needed: ${JSON.stringify(shim)}`)
  process.exit(1)
}

if (!captured) {
  console.log('RESULT: FAIL — plugin registered no tool')
  process.exit(1)
}
console.log(`tool registered: ${captured.name}`)
console.log(`  params: ${JSON.stringify(Object.keys(captured.parameters ?? {}))}`)

const exec = { signal: AbortSignal.timeout(30000) }

// 1) a real image over the network
const good = await captured.execute(
  { url: 'https://www.python.org/static/img/python-logo.png', filename: 'python-logo.png' },
  exec,
)
console.log(`\n[real image] -> ${JSON.stringify(good)}`)
if (good.ok && statSync(good.path).isFile()) {
  const bytes = readFileSync(good.path)
  console.log(`  on disk: ${good.path} (${bytes.length} bytes, magic=${bytes.subarray(1, 4).toString('latin1')})`)
}

// 2) a URL that must fail cleanly
const bad = await captured.execute({ url: 'https://example.invalid/nope.png' }, exec)
console.log(`\n[bad host]   -> ${JSON.stringify(bad)}`)

// 3) a non-URL string must not throw
let threw = false
try {
  await captured.execute({ url: 'not a url' }, exec)
} catch (err) {
  threw = true
  console.log(`\n[non-url]    -> THREW: ${err.message}`)
}
if (!threw) console.log('\n[non-url]    -> handled without throwing')

// 4) rendered output shape the model will see
console.log(`\n[render ok]  -> ${JSON.stringify(captured.output.render({}, good))}`)
console.log(`[render err] -> ${JSON.stringify(captured.output.render({}, bad))}`)

const verdict = good.ok && !bad.ok && !threw ? 'OK — tool works' : 'FAIL'
console.log(`\nRESULT: ${verdict}`)
process.exit(good.ok && !bad.ok ? 0 : 1)
