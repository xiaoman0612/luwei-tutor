// Preset health check: runs dsh-agent-presets' OWN discovery against the
// installed roots, so a broken composition (unresolvable plugin name, bad
// shape) is reported here instead of at the first QQ message.
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

// 路径不写死:DSH_HOME 可覆盖(默认 ~/.dsh),dsh 安装树可用 DSH_APP_PRESETS 指。
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const PROFILE_DIR = join(DSH_HOME, 'profiles', 'qqbot')
const require = createRequire(join(PROFILE_DIR, 'noop.cjs'))

// The package declares no './discovery' subpath export, but the root module
// re-exports discovery's public surface (discoverPresets / SHIPPED_PRESET_ROOT
// / COMPOSITION_FILE), so import the package root.
//
// Resolve it from the APP tree rather than a hardcoded profile path: the
// harness packages live under the CLI's own node_modules, and the shared
// profiles layer also carries a copy. `harnessBase` must be a base from which
// the preset rows' package names resolve — that is the tree where dsh-persona
// and friends actually sit for this deployment.
const APP_PRESETS =
  process.env.DSH_APP_PRESETS ??
  'C:\\Users\\<you>\\AppData\\Roaming\\npm\\node_modules\\@deepseek-ai\\dsh\\node_modules\\@deepseek-ai\\dsh-agent-presets'
const SHARED_PRESETS = join(DSH_HOME, 'profiles', 'node_modules', '@deepseek-ai', 'dsh-agent-presets')
const presetsRoot = existsSync(join(SHARED_PRESETS, 'lib', 'index.js')) ? SHARED_PRESETS : APP_PRESETS
const entryPath = join(presetsRoot, 'lib', 'index.js')

const { discoverPresets, SHIPPED_PRESET_ROOT, COMPOSITION_FILE } = await import(pathToFileURL(entryPath).href)

// The base URL a row's package name resolves against: where the harness lives.
const harnessBase = pathToFileURL(entryPath).href

const roots = [
  { path: SHIPPED_PRESET_ROOT, trust: 'system' },
  { path: join(DSH_HOME, '.agent-presets'), trust: 'user' },
]

const presets = await discoverPresets(roots, harnessBase)

console.log(`roots scanned: ${roots.length}`)
console.log(`composition file name: ${COMPOSITION_FILE}`)
console.log(`harnessBase: ${harnessBase}`)
console.log('')
for (const p of presets) {
  const flag = p.broken ? `BROKEN: ${p.broken}` : 'ok'
  console.log(`${p.broken ? '✗' : '✓'} ${p.id.padEnd(24)} trust=${String(p.trust).padEnd(7)} ${flag}`)
}

// ---- file: 插件可导入性 -----------------------------------------------------
// 发现(discovery)只校验组合形状,看不出插件自己 import 不到东西。
// 2026-09-30 真实事故:profile 里 `dsh-plugin-image-fetch` 是 file: 依赖,加载时的
// realpath 落在工作区(D:\ds workpart\...),于是插件内部那句
// `import { defineTool } from '@deepseek-ai/dsh-tools'` 解析失败 ——
// preset dsh-qq-math 挂载报 "Cannot find package '@deepseek-ai/dsh-tools'",
// 而 discoverPresets 当时仍然报 ok。
// 这里把 profile 的每个 file: 依赖真导入一次,提前把这类问题挡在第一条 QQ 消息之前。
const PROFILE_PKG = join(PROFILE_DIR, 'package.json')
let fileDepsFailed = 0
let fileDepsChecked = 0
console.log('')
console.log('file: 插件可导入性')
try {
  const profilePkg = JSON.parse(readFileSync(PROFILE_PKG, 'utf8'))
  for (const [name, spec] of Object.entries(profilePkg.dependencies ?? {})) {
    if (!String(spec).startsWith('file:')) continue
    const dir = String(spec).slice('file:'.length)
    fileDepsChecked += 1
    try {
      const pluginPkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
      const main = pluginPkg.main ?? 'index.js'
      await import(pathToFileURL(join(dir, main)).href)
      console.log(`✓ ${name} -> ${dir} (main=${main}) 可导入`)
    } catch (err) {
      fileDepsFailed += 1
      console.log(`✗ ${name} -> ${dir}`)
      console.log(`    ${err.message}`)
    }
  }
  if (fileDepsChecked === 0) console.log('(profile 里没有 file: 依赖)')
} catch (err) {
  console.log(`(跳过: ${err.message})`)
}

// The preset the bridge is actually wired to (agent.preset in the profile patch).
// `dsh-qq-bridge` is the plugin's own bundled id: it is reinstalled on every
// startup and its persona row is schema-invalid, so it is NOT what we assert on.
const TARGET_ID = process.argv[2] ?? 'dsh-qq-math'
const target = presets.find((p) => p.id === TARGET_ID)
console.log('')
if (!target) {
  console.log(`RESULT: FAIL — preset "${TARGET_ID}" NOT discovered`)
  process.exitCode = 1
} else if (target.broken) {
  console.log(`RESULT: FAIL — "${TARGET_ID}" discovered but BROKEN: ${target.broken}`)
  process.exitCode = 1
} else if (fileDepsFailed > 0) {
  console.log(`RESULT: FAIL — "${TARGET_ID}" 可发现,但有 ${fileDepsFailed} 个 file: 插件导入失败(见上)`)
  process.exitCode = 1
} else {
  console.log(`RESULT: OK — "${TARGET_ID}" is mountable (name=${target.name ?? target.id}, trust=${target.trust}); ${fileDepsChecked} 个 file: 插件均可导入`)
}
