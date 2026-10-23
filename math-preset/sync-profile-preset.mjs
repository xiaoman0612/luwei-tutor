#!/usr/bin/env node
// Sync the qqbot profile's INLINE copy of this preset with the installed package.
//
// WHY THIS EXISTS
// In DSH 0.2 the agent-preset registry does not scan `~/.dsh/.agent-presets`, so
// `~/.dsh/profiles/qqbot/cordis.patch.yml` carries a full inline copy of the
// composition (persona text, image-fetch row, ...). `install-preset.mjs` writes
// only the package (`~/.dsh/.agent-presets/dsh-qq-math`), and NOTHING else
// updates the profile copy -- so persona/plugin edits silently kept running the
// old text (found 2026-10-13 while optimising picture-turn latency).
//
// WHAT IT DOES
// Replaces the plugin list inside the inline preset row with the freshly
// installed package's plugin list, re-indented by +10 spaces. Everything else in
// the profile is preserved byte for byte, and a timestamped .bak is written
// first. Idempotent: running it twice changes nothing.
//
// USAGE
//   node install-preset.mjs        # writes the package
//   node sync-profile-preset.mjs   # mirrors it into the profile
//   node sync-profile-preset.mjs --check   # report drift, write nothing

import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC = dirname(fileURLToPath(import.meta.url))
const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), '.dsh')
const PACKAGE = join(DSH_HOME, '.agent-presets', 'dsh-qq-math', 'agent.cordis.yml')
const PROFILE = process.env.LUWEI_PROFILE ?? join(DSH_HOME, 'profiles', 'qqbot', 'cordis.patch.yml')
const PLUGIN_INDENT = ' '.repeat(10) // package `- id: persona` -> profile indent
const CHECK_ONLY = process.argv.slice(2).includes('--check')

const readUtf8 = async (p) => {
  const text = await readFile(p)
  // A BOM would break the YAML key we match on; strip it if some editor added one.
  const raw = text.toString('utf8')
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
}

// Plugin list as written by install-preset.mjs: single-line entries, no
// top-level keys, blank lines between rows (they carry over untouched).
const pkgText = await readUtf8(PACKAGE)
if (!/^- id: persona\s*$/m.test(pkgText)) {
  throw new Error(`${PACKAGE} does not look like a composed package (no "- id: persona" row)`)
}
const pkgLines = pkgText.replace(/\n+$/, '').split('\n')
const built = pkgLines.map((l) => (l.trim() === '' ? '' : PLUGIN_INDENT + l))

const profileText = await readUtf8(PROFILE)
const lines = profileText.replace(/\n+$/, '').split('\n')

const insertAt = lines.findIndex((l, i) => l === '- insert:' && lines[i + 1] === '    - id: preset-dsh-qq-math')
if (insertAt < 0) throw new Error(`${PROFILE}: no "- insert:" row followed by "- id: preset-dsh-qq-math"`)
let pluginsAt = -1
for (let i = insertAt + 1; i < lines.length; i += 1) {
  if (/^ {8}plugins:\s*$/.test(lines[i])) { pluginsAt = i; break }
  if (i > insertAt + 12) break
}
if (pluginsAt < 0) throw new Error(`${PROFILE}: no "        plugins:" line inside the inline preset row`)

const head = lines.slice(0, pluginsAt + 1)
const outLines = head.concat(built)

// ── the bridge agent row: two LOCAL FORK keys that upstream config.js lacks ──
// Kept here so a fresh/rebuilt profile gets them too. Both are matched by their
// own key line, so re-running never duplicates them.
const AGENT_KEYS = [
  {
    keyRe: /^ {10}reasoningEffort:/,
    anchor: '          model: deepseek-flash',
    where: 'after',
    block: [
      '          # LOCAL FORK: upstream config.js had no reasoningEffort key at all',
      '          # (zod silently dropped it), and DSH itself defaults to "high"',
      '          # (dsh-llm-deepseek/lib/index.js:1694). Measured 2026-10-13: one',
      '          # picture turn burned 42k output tokens over 77 steps, most of it',
      '          # thinking. Values: off | low | high | max.',
      '          reasoningEffort: low',
    ],
  },
  {
    keyRe: /^ {10}streamText:/,
    anchor: '          streamReasoning: false',
    where: 'before',
    block: [
      '          # LOCAL FORK (0.2 fix): upstream gated streaming on',
      '          # `streamText && !controlDispatcher`, which was never true, so a long',
      '          # turn sent nothing until it finished — a 5-minute picture turn looked',
      '          # frozen. With this on, text deltas go out while they are generated',
      '          # (the ack line still arrives first).',
      '          streamText: true',
    ],
  },
]
for (const { keyRe, anchor, where, block } of AGENT_KEYS) {
  if (outLines.some((l) => keyRe.test(l))) continue
  const at = outLines.indexOf(anchor)
  if (at < 0) throw new Error(`${PROFILE}: anchor ${JSON.stringify(anchor)} not found, cannot add ${keyRe}`)
  outLines.splice(where === 'after' ? at + 1 : at, 0, ...block)
}

const next = outLines.join('\n') + '\n'

const drift = next !== profileText
if (!drift) {
  console.log(JSON.stringify({ profile: PROFILE, changed: false, pluginLines: built.length }, null, 2))
  process.exit(0)
}
if (CHECK_ONLY) {
  const current = lines.slice(pluginsAt + 1)
  console.log(JSON.stringify({
    profile: PROFILE,
    changed: true,
    reason: 'inline preset plugin list differs from the installed package',
    currentLines: current.length,
    wantedLines: built.length,
    hint: 'run `node sync-profile-preset.mjs` (no --check) to fix',
  }, null, 2))
  process.exit(3)
}

// Sanity: the persona text and the image-fetch cwd we care about must survive.
for (const marker of [
  '- id: persona', '- id: image-fetch', "cwd: 'D:/ds workpart'", 'region mode',
  '          streamText: true', '          reasoningEffort: low',
]) {
  if (!next.includes(marker)) throw new Error(`refusing to write: "${marker}" missing from the new profile`)
}
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backup = `${PROFILE}.bak-${stamp}`
await copyFile(PROFILE, backup)
await writeFile(PROFILE, next, 'utf8')
console.log(JSON.stringify({
  profile: PROFILE,
  changed: true,
  backup,
  pluginLines: built.length,
  bytes: Buffer.byteLength(next, 'utf8'),
}, null, 2))
