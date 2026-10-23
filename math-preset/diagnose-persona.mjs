// Loader-faithful diagnostic: parse the installed preset with the harness YAML
// loader (same js-yaml + !!js tag), then print the persona row's RAW config keys
// and validate them against dsh-persona's real schema.
//
// This exists because a text-level assertion can pass while the loader still
// receives something else — the disagreement has to be resolved against the
// object the loader actually builds.
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// 与 validate-persona.mjs 同一套路径规则:DSH_HOME 可覆盖,默认 ~/.dsh。
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const profiles = join(DSH_HOME, 'profiles')
const presetId = process.argv[2] ?? 'dsh-qq-math'
const compositionPath = join(DSH_HOME, '.agent-presets', presetId, 'agent.cordis.yml')
console.log(`preset id: ${presetId}`)

const req = createRequire(join(profiles, 'qqbot', 'package.json'))
const jsYaml = req('js-yaml')

// The harness supports `!!js` (an expression evaluated against the loader ctx).
// Register it so the document parses like the loader does.
const jsType = new jsYaml.Type('tag:yaml.org,2002:js', {
  kind: 'scalar',
  construct: (data) => data,
})
const schema = jsYaml.DEFAULT_SCHEMA.extend([jsType])

const text = await readFile(compositionPath, 'utf8')
const docs = jsYaml.load(text, { schema })

console.log(`composition rows: ${docs.length}`)
const persona = docs.find((row) => row && row.id === 'persona')
if (!persona) {
  console.log('RESULT: FAIL — no persona row found')
  process.exit(1)
}

console.log(`persona.name: ${persona.name}`)
console.log(`persona.config keys: ${JSON.stringify(Object.keys(persona.config ?? {}))}`)
const cfg = persona.config ?? {}
console.log(`  prefix type=${typeof cfg.prefix} length=${cfg.prefix?.length ?? 'undefined'}`)
console.log(`  suffix type=${typeof cfg.suffix} length=${cfg.suffix?.length ?? 'undefined'}`)
console.log(`  prefix first 80 chars: ${JSON.stringify(String(cfg.prefix ?? '').slice(0, 80))}`)

const { Config } = await import(
  pathToFileURL(join(profiles, 'node_modules', '@deepseek-ai', 'dsh-persona', 'lib', 'index.js')).href,
)
try {
  const validated = Config(cfg)
  console.log(`RESULT: OK — loader-built config passes dsh-persona.Config (prefix=${validated.prefix.length})`)
} catch (err) {
  console.log(`RESULT: FAIL — ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 1
}
