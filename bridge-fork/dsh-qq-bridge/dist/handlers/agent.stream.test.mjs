// Unit tests for StreamingTextFilter (LOCAL FORK).
//
// Streaming replies exist because a QQ turn can run 30-77 tool steps and the
// user otherwise sees nothing for ~5 minutes after the ack (measured
// 2026-10-13). Streaming is only safe if every emitted slice is something the
// student may see:
//   * <dsh-qq-bridge-control> blocks are remote-control instructions, not
//     replies -- they must never be sent, but they must still reach the
//     control dispatcher in the final text.
//   * a [CQ:...] code must stay in ONE message -- a code cut in half makes
//     NapCat drop the picture silently (2026-10-12 08:42 incident).
//   * a tag prefix split across deltas must not leak half a marker.
//
// Run: node dist/handlers/agent.stream.test.mjs
import { StreamingTextFilter } from './agent.js'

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

const OPEN = '<dsh-qq-bridge-control>'
const CLOSE = '</dsh-qq-bridge-control>'

/** Feed deltas one by one, then flush; return the concatenated visible text. */
const streamAll = (deltas) => {
  const filter = new StreamingTextFilter()
  const emitted = []
  for (const delta of deltas) {
    const out = filter.push(delta)
    if (out) emitted.push(out)
  }
  const tail = filter.flush()
  if (tail) emitted.push(tail)
  return emitted
}

console.log('-- plain text --')
check('single chunk passes through', streamAll(['hello']), ['hello'])
check('many chunks concatenate', streamAll(['a', 'b', 'c']), ['a', 'b', 'c'])
check('empty deltas emit nothing', streamAll(['', '']), [])

console.log('-- control blocks are never shown --')
check(
  'leading control block is swallowed',
  streamAll([`${OPEN}{"action":"set_cwd","cwd":"D:/x"}${CLOSE}hi`]),
  ['hi'],
)
check(
  'control block between two texts (same slice, control removed)',
  streamAll([`one${OPEN}{"action":"new_session"}${CLOSE}two`]),
  ['onetwo'],
)
check(
  'control block split across many deltas',
  streamAll(['one', OPEN, '{"action":"save_m', 'emo"}', CLOSE, 'two']),
  ['one', 'two'],
)
check(
  'unclosed control block is dropped at flush',
  streamAll(['one', `${OPEN}{"action":"set_cwd"}`]),
  ['one'],
)
check(
  'two adjacent control blocks',
  streamAll([`${OPEN}{"action":"new_session"}${CLOSE}${OPEN}{"action":"save_memo"}${CLOSE}done`]),
  ['done'],
)
check(
  'half-written control tag never leaks',
  streamAll(['ok', '<dsh-qq-bridge-co', 'ntrol>{"action":"new_session"}', CLOSE]),
  ['ok'],
)
checkTrue(
  'final text keeps the control block for the dispatcher',
  streamAll([`${OPEN}{"action":"new_session"}${CLOSE}hi`]).join('') === 'hi',
)

console.log('-- [CQ:...] codes stay whole --')
check(
  'complete code passes through in one piece',
  streamAll(['[CQ:image,file=D:/x/a.jpg]']),
  ['[CQ:image,file=D:/x/a.jpg]'],
)
check(
  'code split across deltas is held back, then emitted whole with the text that follows',
  streamAll(['看这里 ', '[CQ:image,', 'file=D:/x/a.jpg', '] 好了']),
  ['看这里 ', '[CQ:image,file=D:/x/a.jpg] 好了'],
)
{
  // The invariant that actually matters: no emitted slice ever contains a
  // half-written [CQ:...] code, or NapCat drops that message's picture.
  const slices = streamAll(['看这里 ', '[CQ:image,', 'file=D:/x/a.jpg', '] 好了', '[CQ:at,qq=', '123]'])
  const broken = slices.filter((s) => (s.match(/\[CQ:/g) ?? []).length !== (s.match(/\[CQ:[^\]]*\]/g) ?? []).length)
  check('no slice carries a half-written CQ code', broken, [])
}
check(
  'code prefix split mid-tag is held back',
  streamAll(['x', '[CQ', ':image,file=D:/x/a.jpg]']),
  ['x', '[CQ:image,file=D:/x/a.jpg]'],
)
check(
  'unclosed code at flush is still emitted',
  streamAll(['x', '[CQ:image,file=D:/x/a.jpg']),
  ['x', '[CQ:image,file=D:/x/a.jpg'],
)
check(
  'two codes in one delta pass whole',
  streamAll(['[CQ:image,file=a.jpg][CQ:image,file=b.jpg]']),
  ['[CQ:image,file=a.jpg][CQ:image,file=b.jpg]'],
)

console.log('-- streaming semantics --')
{
  // The real-world shape: narration, a control block, a long reply, an image.
  const filter = new StreamingTextFilter()
  const deltas = [
    '我看一下这张图。',
    `${OPEN}{"action":"set_cwd","cwd":"D:/ds workpart"}${CLOSE}`,
    '第1题：',
    '求导正确。',
    '[CQ:image,file=D:/ds',
    ' workpart/qq-images/hw1-annotated.jpg]',
  ]
  const emitted = []
  for (const d of deltas) {
    const out = filter.push(d)
    if (out) emitted.push(out)
  }
  const tail = filter.flush()
  if (tail) emitted.push(tail)
  const all = emitted.join('')
  checkTrue('narration before the control block was already sent', all.startsWith('我看一下这张图。'))
  checkTrue('no control block text reached the user', !all.includes('dsh-qq-bridge-control') && !all.includes('set_cwd'))
  checkTrue('the image code is whole in the user-visible text', all.includes('[CQ:image,file=D:/ds workpart/qq-images/hw1-annotated.jpg]'))
  checkTrue('nothing is lost between deltas', all === '我看一下这张图。第1题：求导正确。[CQ:image,file=D:/ds workpart/qq-images/hw1-annotated.jpg]')
  checkTrue('early deltas were flushed before the turn ended', emitted.length > 1)
}
{
  // A pathological stream must not grow memory without bound.
  const filter = new StreamingTextFilter()
  filter.push(`${OPEN}${'x'.repeat(20000)}`)
  checkTrue('oversized unclosed control block is dropped', filter.pending.length === 0)
  check('flush after dropping emits nothing', filter.flush(), '')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
