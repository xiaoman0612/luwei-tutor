// Validate the persona row of the installed preset against dsh-persona's REAL
// schema, rather than trusting a text assertion. A shape error like a missing
// `prefix` is legal YAML but fails at mount time, which is exactly the failure
// that reached the user's QQ chat.
import { pathToFileURL } from 'node:url'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

// 路径不写死:容器上设 DSH_HOME 即可复用同一套自检;Windows 不设时仍是 ~/.dsh。
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const persona = await import(
  pathToFileURL(join(DSH_HOME, 'profiles', 'node_modules', '@deepseek-ai', 'dsh-persona', 'lib', 'index.js')).href,
)

const compositionPath = join(DSH_HOME, '.agent-presets', process.argv[2] ?? 'dsh-qq-math', 'agent.cordis.yml')
const text = await readFile(compositionPath, 'utf8')
console.log(`composition: ${compositionPath}`)

// Pull the persona row's config out with the same line-scanning used to write it.
const all = text.split('\n')
const start = all.findIndex((l) => /^- id: persona\s*$/.test(l))
let end = start + 1
while (end < all.length && !/^- /.test(all[end])) end += 1
const row = all.slice(start, end)

const scalar = (key) => {
  const at = row.indexOf(`    ${key}: |-`)
  if (at < 0) return undefined
  const body = []
  for (let i = at + 1; i < row.length; i += 1) {
    if (/^ {4}\S/.test(row[i])) break
    body.push(row[i].slice(12)) // strip the computed 12-space indent
  }
  return body.join('\n').replace(/\n+$/, '')
}

const config = { prefix: scalar('prefix'), suffix: scalar('suffix') ?? '' }
console.log(`prefix length: ${config.prefix?.length ?? 'MISSING'}`)
console.log(`suffix length: ${config.suffix.length}`)

let verdict
try {
  const validated = persona.Config(config)
  verdict = `OK — dsh-persona accepts this config (prefix=${validated.prefix.length} chars, suffix=${validated.suffix.length} chars)`
} catch (err) {
  verdict = `FAIL — ${err instanceof Error ? err.message : String(err)}`
}

console.log(`RESULT: ${verdict}`)
if (!verdict.startsWith('OK')) process.exitCode = 1

// Schema validity is not the point of this preset: the STANCE is. A persona that
// mounts fine but solves problems outright is the regression the user actually
// cares about, so assert the hint-first markers here too.
const STANCE_MARKERS = ['ASK, DO NOT LECTURE', '先回答我', 'GRADE IT FIRST', 'GRADE EVERY NUMBERED ITEM']
const missing = STANCE_MARKERS.filter((m) => !text.includes(m))
console.log(missing.length === 0 ? 'STANCE: OK — hint-first contract present' : `STANCE: FAIL — missing ${missing.join(', ')}`)
if (missing.length > 0) process.exitCode = 1
