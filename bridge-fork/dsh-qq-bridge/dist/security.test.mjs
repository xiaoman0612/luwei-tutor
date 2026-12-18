// Unit test for the fork's scope-aware sender gate.
//
// Requirement under test:
//   * PRIVATE  — 璐微 answers ANYONE (access.privateOpen), regardless of the
//     sender whitelist.
//   * GROUP    — trigger mechanism is UNCHANGED: sender must still be in
//     admin/allowlist AND the message must address the bot (@ or the 5-minute
//     follow-up window). See at-gate.test.mjs for the mention gate itself.
import { AccessGate } from './security.js'
import { MessageRouter } from './router.js'

// `onebot/client.js` imports the `ws` package, which only resolves where the
// plugin is actually installed (a DSH profile / node_modules). The send-path
// section below is skipped when it cannot be imported, so this file stays
// runnable straight from the fork directory.
let OnebotClient
try {
  ;({ OnebotClient } = await import('./onebot/client.js'))
} catch {
  console.log('(onebot/client.js unavailable here — skipping the send-path section)')
}

const BOT = 1000000001
const ADMIN = BOT
const LISTED = 1000000002
const STRANGER = 2239433455 // NOT in the allowlist
const G = 729104672

let pass = 0
let fail = 0

function check(name, actual, expected) {
  const ok = actual === expected
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}\n       actual   ${JSON.stringify(actual)}`)
}

const priv = (user, extra = {}) => ({
  post_type: 'message',
  message_type: 'private',
  user_id: user,
  raw_message: '求极限 lim(x→0) sin(x)/x',
  message_id: 1,
  ...extra,
})
const group = (user, raw, message) => ({
  post_type: 'message',
  message_type: 'group',
  group_id: G,
  user_id: user,
  raw_message: raw,
  message_id: 2,
  ...(message ? { message } : {}),
})
const atSeg = (qq = String(BOT)) => ({ type: 'at', data: { qq } })
const txt = (text) => ({ type: 'text', data: { text } })

function makeGate(overrides = {}) {
  return new AccessGate({
    adminQq: ADMIN,
    allowlist: [LISTED],
    commandPrefix: '',
    mode: 'whitelist',
    privateOpen: true,
    ...overrides,
  })
}

// -- AccessGate.allowScope ----------------------------------------------------
console.log('-- scope-aware sender gate --')
{
  const g = makeGate()
  check('private: stranger allowed (privateOpen)', g.allowScope('private', priv(STRANGER)), true)
  check('private: admin allowed', g.allowScope('private', priv(ADMIN)), true)
  check('private: allowlisted allowed', g.allowScope('private', priv(LISTED)), true)
  check('group: stranger still blocked (unchanged)', g.allowScope('group', group(STRANGER, 'x')), false)
  check('group: allowlisted still allowed', g.allowScope('group', group(LISTED, 'x')), true)
  check('group: admin still allowed', g.allowScope('group', group(ADMIN, 'x')), true)
}
{
  const g = makeGate({ privateOpen: false })
  check('privateOpen:false falls back to whitelist (stranger)', g.allowScope('private', priv(STRANGER)), false)
  check('privateOpen:false keeps allowlisted senders', g.allowScope('private', priv(LISTED)), true)
}
{
  const g = makeGate({ mode: 'open' })
  check('mode:open still lets anyone in (private)', g.allowScope('private', priv(STRANGER)), true)
  check('mode:open still lets anyone in (group)', g.allowScope('group', group(STRANGER, 'x')), true)
}
{
  // Upstream compatibility: allow() ignores scope and stays whitelist-based.
  const g = makeGate()
  check('allow() unchanged for a stranger', g.allow(priv(STRANGER)), false)
  check('allow() unchanged for the admin', g.allow(priv(ADMIN)), true)
}

// -- MessageRouter integration ------------------------------------------------
/** Router with one catch-all handler that replies; records every send. */
function makeRouter(gate) {
  const sent = []
  const outbound = async (scope, targetId, text, replyTarget, originGroupId) => {
    sent.push({ scope, targetId, text, replyTarget, originGroupId })
  }
  const router = new MessageRouter(gate, outbound)
  router.register({
    name: 'echo',
    test: () => true,
    run: async (ctx) => {
      await ctx.respond(`reply:${ctx.payload}`)
    },
  })
  router.setMentionGate(BOT, true)
  return { router, sent }
}

console.log('\n-- private: anyone gets an answer --')
{
  const { router, sent } = makeRouter(makeGate())
  const consumed = await router.route(priv(STRANGER))
  check('stranger DM is consumed by the agent', consumed, true)
  check('  ...one reply sent', sent.length, 1)
  check('  ...back to the stranger, as a private message', `${sent[0]?.scope}:${sent[0]?.targetId}`, `private:${STRANGER}`)
  check('  ...carrying the answer', sent[0]?.text, 'reply:求极限 lim(x→0) sin(x)/x')
  check('  ...no mention needed', sent[0]?.originGroupId, undefined)
}
{
  // Group temp session (non-friend): NapCat reports message_type=private with
  // sub_type=group and a group_id, and will only deliver the reply if the
  // outgoing send_private_msg carries that group_id.
  const { router, sent } = makeRouter(makeGate())
  const consumed = await router.route(priv(STRANGER, { sub_type: 'group', group_id: G }))
  check('temp-session DM is consumed', consumed, true)
  check('  ...reply carries the origin group', sent[0]?.originGroupId, G)
}
{
  const { router, sent } = makeRouter(makeGate())
  check('friend DM (sub_type=friend) never carries a group', await router.route(priv(STRANGER, { sub_type: 'friend' })), true)
  check('  ...origin group stays undefined', sent[0]?.originGroupId, undefined)
}
{
  const { router, sent } = makeRouter(makeGate({ privateOpen: false }))
  check('privateOpen:false restores upstream silence', await router.route(priv(STRANGER)), false)
  check('  ...nothing sent', sent.length, 0)
}
{
  const { router, sent } = makeRouter(makeGate({ commandPrefix: '/dsh' }))
  check('commandPrefix still applies to private (no prefix -> ignored)', await router.route(priv(STRANGER)), false)
  check('  ...prefixed message passes', await router.route(priv(STRANGER, { raw_message: '/dsh 求导' })), true)
  check('  ...prefix stripped from the payload', sent[0]?.text, 'reply:求导')
}

console.log('\n-- group: trigger mechanism unchanged --')
{
  const { router, sent } = makeRouter(makeGate())
  check('stranger in group is still blocked (whitelist)', await router.route(group(STRANGER, '@璐微 求极限')), false)
  check('  ...nothing sent', sent.length, 0)
}
{
  const { router, sent } = makeRouter(makeGate())
  check(
    'allowlisted member must still @ the bot',
    await router.route(group(LISTED, '大家早上好')),
    false,
  )
  check('  ...nothing sent for plain chatter', sent.length, 0)
  check(
    'allowlisted member with @ passes',
    await router.route(group(LISTED, '求极限[CQ:at,qq=1000000001]')),
    true,
  )
  check('  ...mention stripped from the payload', sent[0]?.text, 'reply:求极限')
  check('  ...reply goes back to the group', `${sent[0]?.scope}:${sent[0]?.targetId}`, `group:${G}`)
}
{
  // Bare @ opens the one-shot 5-minute window: the follow-up needs no mention.
  const { router, sent } = makeRouter(makeGate())
  check('bare @bot is not answered by itself', await router.route(group(LISTED, '[CQ:at,qq=1000000001]')), false)
  check('  ...nothing sent yet', sent.length, 0)
  check('follow-up message passes without @', await router.route(group(LISTED, '求极限 lim sinx/x')), true)
  check('  ...payload is the follow-up text', sent[0]?.text, 'reply:求极限 lim sinx/x')
  check('  ...window is one-shot', await router.route(group(LISTED, '再来一题')), false)
}
{
  // Structured array (how NapCat really renders a picked @) still wins.
  const { router, sent } = makeRouter(makeGate())
  check(
    'structured @ segment passes in group',
    await router.route(group(LISTED, '@璐微 ping', [txt('@璐微'), atSeg(), txt(' ping')])),
    true,
  )
  check('  ...nickname token stripped', sent[0]?.text, 'reply:ping')
}
{
  const { router } = makeRouter(makeGate())
  check('group gate stays off for private (unchanged)', await router.route(priv(STRANGER)), true)
}

console.log('\n-- NapCat send path: group temp session carries group_id --')
if (!OnebotClient) {
  console.log('skip (onebot/client.js not importable here)')
} else {
  const frames = []
  const transport = {
    connect: async () => {},
    onFrame: () => () => {},
    send: async (frame) => { frames.push(frame) },
    dispose: async () => {},
  }
  const client = new OnebotClient(transport)
  await client.sendPrivate(STRANGER, 'answer', undefined, G)
  check('temp session sends send_private_msg', frames[0]?.action, 'send_private_msg')
  check('  ...to the stranger', frames[0]?.params?.user_id, STRANGER)
  check('  ...carrying group_id (NapCat needs it for non-friends)', frames[0]?.params?.group_id, G)
  await client.sendPrivate(STRANGER, 'answer')
  check('friend DM adds no group_id', 'group_id' in (frames[1]?.params ?? {}), false)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
