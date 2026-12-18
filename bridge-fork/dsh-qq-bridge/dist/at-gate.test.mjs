// Unit test for the fork's @-mention gate: stateless matching plus the stateful
// "bare @bot, then the question in the next message" window.
import {
  mentionMarkers,
  stripMention,
  matchMention,
  createMentionGate,
  arrayMentionsBot,
  DEFAULT_FOLLOWUP_TTL_MS,
} from './at-gate.js'

const BOT = 1000000001
const G = 729104672 // group id
const U1 = 1000000002
const U2 = 10001

let pass = 0
let fail = 0

function check(name, actual, expected) {
  const ok = actual === expected
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}\n       actual   ${JSON.stringify(actual)}`)
}

const group = (raw, user = U1, gid = G) => ({
  post_type: 'message',
  message_type: 'group',
  group_id: gid,
  user_id: user,
  raw_message: raw,
})

/** Group event carrying the STRUCTURED array, as NapCat actually sends it. */
const groupArr = (raw, message, user = U1, gid = G) => ({
  ...group(raw, user, gid),
  message,
})
const atSeg = (qq = String(BOT)) => ({ type: 'at', data: { qq } })
const txt = (text) => ({ type: 'text', data: { text } })
const priv = (raw, user = U1) => ({
  post_type: 'message',
  message_type: 'private',
  user_id: user,
  raw_message: raw,
})

console.log(`markers: ${JSON.stringify(mentionMarkers(BOT))}`)
console.log(`default follow-up window: ${DEFAULT_FOLLOWUP_TTL_MS / 1000}s\n`)

// -- the live-capture regression --------------------------------------------
// Captured verbatim from NapCat: the mention sat at the END of the message.
// An earlier version dropped "everything before the mention", which turned this
// into an empty payload and silently discarded a valid question. This case is
// the reason the gate removes mentions in place instead.
console.log('-- live-capture regression (mention AFTER the text) --')
check(
  'ping[CQ:at,qq=BOT] -> ping',
  stripMention('ping[CQ:at,qq=1000000001]', BOT),
  'ping',
)
check(
  'trailing space after mention',
  stripMention('ping[CQ:at,qq=1000000001] ', BOT),
  'ping',
)
check(
  'question then mention',
  stripMention('求极限 lim(x→0) sin(x)/x[CQ:at,qq=1000000001]', BOT),
  '求极限 lim(x→0) sin(x)/x',
)
check(
  'text on BOTH sides is kept',
  stripMention('这题[CQ:at,qq=1000000001]怎么做', BOT),
  '这题 怎么做',
)
check('mention first still works', stripMention('[CQ:at,qq=1000000001] 求极限', BOT), '求极限')
check('two mentions, text kept', stripMention('[CQ:at,qq=1000000001] a [CQ:at,qq=1000000001] b', BOT), 'a b')
check('bare mention at end is still empty', stripMention('ping'.replace('ping', '') + '[CQ:at,qq=1000000001]', BOT), '')

// -- structured-array detection (the reliable path) ---------------------------
// NapCat renders a mention to the user as `@璐微` (nickname) while raw_message
// may carry the number, and a live capture showed the mention after the text.
// The array is therefore the authoritative signal.
console.log('\n-- structured array detection --')
check('array at segment targeting the bot', arrayMentionsBot([txt('ping'), atSeg()], BOT), true)
check('array at segment for someone else', arrayMentionsBot([txt('ping'), atSeg('10001')], BOT), false)
check('array at-all counts', arrayMentionsBot([atSeg('all')], BOT), true)
check('no array', arrayMentionsBot(undefined, BOT), false)
{
  const g = createMentionGate()
  const d = g.decide(groupArr('ping[CQ:at,qq=1000000001]', [txt('ping'), atSeg()]), BOT)
  check('array-driven: mention after text passes', d.action, 'pass')
  check('  ...payload is the question', d.payload, 'ping')
  check('  ...via mention', d.via, 'mention')
}
{
  const g = createMentionGate()
  const d = g.decide(groupArr('@璐微 ping', [txt('@璐微'), txt(' ping'), atSeg()]), BOT)
  check('array-driven: nickname-rendered mention passes', d.action, 'pass')
  check('  ...nickname token stripped', d.payload, 'ping')
}
{
  const g = createMentionGate()
  const d = g.decide(groupArr('求极限[CQ:at,qq=1000000001]', [txt('求极限'), atSeg()]), BOT)
  check('array-driven: question before mention', d.payload, '求极限')
}
{
  const g = createMentionGate()
  const d = g.decide(groupArr('@璐微', [atSeg()]), BOT)
  check('array-driven: bare mention opens a window, agent not called', d.action, 'drop')
  check('  ...window is open', g.size, 1)
}
{
  const g = createMentionGate()
  check('array at someone else does not pass', g.decide(groupArr('闲聊', [txt('闲聊'), atSeg('10001')]), BOT).action, 'drop')
}
{
  // Configurable plain-text alias, for keyboards that cannot pick the member.
  const g = createMentionGate({ aliases: ['璐微'] })
  const d = g.decide(group('@璐微 求极限'), BOT)
  check('configured alias passes', d.action, 'pass')
  check('  ...alias stripped from payload', d.payload, '求极限')
}

// -- stateless matching ------------------------------------------------------
console.log('\n-- mention forms --')
check('CQ string', stripMention('[CQ:at,qq=1000000001] 求极限', BOT), '求极限')
check('CQ quoted', stripMention('[CQ:at,qq="1000000001"] 求极限', BOT), '求极限')
check('CQ single-quoted', stripMention("[CQ:at,qq='1000000001'] 求极限", BOT), '求极限')
check('array @QQ', stripMention('@1000000001 求极限', BOT), '求极限')
check('at-all', stripMention('[CQ:at,qq=all] 求助', BOT), '求助')
// Text on the far side of the mention is KEPT (see the regression block above):
// it is often the quoted context or the student's own framing, and the agent
// benefits from it. Only the mention markers themselves are removed.
check('text before mention is kept', stripMention('老王 [CQ:at,qq=1000000001] 求极限', BOT), '老王 求极限')
check('mention mid-message keeps both sides', stripMention('这题 [CQ:at,qq=1000000001] 怎么做', BOT), '这题 怎么做')
check('no mention', stripMention('大家早上好', BOT), undefined)
check('mentions someone else', stripMention('[CQ:at,qq=10001] 你看', BOT), undefined)
check('empty message', stripMention('', BOT), undefined)
check('no bot qq', stripMention('[CQ:at,qq=1000000001] hi', 0), undefined)
check(
  'matchMention bare',
  JSON.stringify(matchMention('[CQ:at,qq=1000000001]', BOT)),
  JSON.stringify({ mentioned: true, rest: '' }),
)

// -- stateful: @ then question in separate messages --------------------------
console.log('\n-- follow-up window --')
{
  const g = createMentionGate()
  check('bare @bot is dropped (no agent call)', g.decide(group('[CQ:at,qq=1000000001]'), BOT).action, 'drop')
  const d = g.decide(group('求极限 lim sinx/x'), BOT)
  check('next message passes without @', d.action, 'pass')
  check('  ...and carries the question', d.payload, '求极限 lim sinx/x')
  check('  ...marked as followup', d.via, 'followup')
  check('window is one-shot', g.decide(group('再来一题'), BOT).action, 'drop')
}
{
  const g = createMentionGate()
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  check('window does not leak to another person', g.decide(group('求极限', U2), BOT).action, 'drop')
}
{
  const g = createMentionGate()
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  check('window does not leak to another group', g.decide(group('求极限', U1, 999), BOT).action, 'drop')
}
{
  const g = createMentionGate()
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  check(
    'mention with content passes immediately',
    g.decide(group('[CQ:at,qq=1000000001] 求导'), BOT).payload,
    '求导',
  )
  check('  ...and closes the window', g.decide(group('第二条'), BOT).action, 'drop')
}
{
  let t = 1_000_000
  const g = createMentionGate({ ttlMs: 60_000, now: () => t })
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  t += 59_000
  check('window still open just before expiry', g.decide(group('题目'), BOT).action, 'pass')
}
{
  let t = 1_000_000
  const g = createMentionGate({ ttlMs: 60_000, now: () => t })
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  t += 61_000
  check('window expires after the TTL', g.decide(group('题目'), BOT).action, 'drop')
}
{
  const g = createMentionGate()
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  check('empty follow-up is dropped', g.decide(group('   '), BOT).action, 'drop')
}
{
  const g = createMentionGate()
  g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  const again = g.decide(group('[CQ:at,qq=1000000001]'), BOT)
  check('two bare mentions stay one window', again.action === 'drop' && g.size === 1, true)
}
{
  const g = createMentionGate()
  check('plain chatter never passes in a group', g.decide(group('大家好啊'), BOT).action, 'drop')
}
{
  const g = createMentionGate()
  // The gate is GROUP-ONLY by contract: router.js invokes decide() solely when
  // `scope === 'group'`, so a private event reaching the gate means the caller
  // misused it. Dropping is the safe answer.
  check('gate is group-only (private never reaches it)', g.decide(priv('求极限'), BOT).action, 'drop')
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
