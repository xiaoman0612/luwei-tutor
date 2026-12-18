// Unit tests for quoted-message resolution: parsing the reply marker, rendering
// a fetched message, and folding it into what the agent reads.
import {
  parseReplyId,
  stripReplyMarkers,
  renderQuoted,
  createReplyResolver,
  composePayloadWithQuote,
} from './reply-context.js'

let pass = 0
let fail = 0
const check = (name, actual, expected) => {
  const ok = actual === expected
  if (ok) pass += 1
  else fail += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`)
  if (!ok) console.log(`       expected ${JSON.stringify(expected)}\n       actual   ${JSON.stringify(actual)}`)
}

// ── real payloads captured live from NapCat ─────────────────────────────────
const LIVE_1 = '[CQ:reply,id=711379634][CQ:at,qq=1000000001]'
const LIVE_2 = '[CQ:reply,id=711379634]求这个定积分'
const LIVE_3 = '[CQ:reply,id=711379634]求这个定积分[CQ:at,qq=1000000001]'
const LIVE_IMG =
  '[CQ:image,file=A4E1DE702FAB9CB34309F9E2523F493C.png,sub_type=0,url=https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhS2cHOd,file_size=93068]'

console.log('-- marker parsing (live payloads) --')
check('live 1 id', parseReplyId(LIVE_1), '711379634')
check('live 2 id', parseReplyId(LIVE_2), '711379634')
check('live 3 id', parseReplyId(LIVE_3), '711379634')
check('quoted id form', parseReplyId('[CQ:reply,id="12345"]'), '12345')
check('no reply -> undefined', parseReplyId('[CQ:at,qq=1000000001] 求极限'), undefined)
check('non-string safe', parseReplyId(undefined), undefined)

console.log('\n-- marker stripping --')
// NB: this helper removes ONLY reply markers. Mention markers are the gate's
// job (at-gate.js), so a leftover `[CQ:at,…]` here is correct.
check('live 1 -> only the at marker remains', stripReplyMarkers(LIVE_1), '[CQ:at,qq=1000000001]')
check('live 2 -> words', stripReplyMarkers(LIVE_2), '求这个定积分')
check('live 3 -> words + at marker', stripReplyMarkers(LIVE_3), '求这个定积分[CQ:at,qq=1000000001]')
check('multiple markers', stripReplyMarkers('[CQ:reply,id=1]a[CQ:reply,id=2]b'), 'a b')

console.log('\n-- rendering a fetched message --')
{
  const quoted = renderQuoted([
    { type: 'text', data: { text: '这道题怎么做' } },
    { type: 'image', data: { file: 'a.png', url: 'https://example.invalid/a.png' } },
  ])
  check('text extracted', quoted.text, '这道题怎么做')
  check('image count', quoted.images.length, 1)
  check('image url', quoted.images[0].url, 'https://example.invalid/a.png')
  check('image filename', quoted.images[0].file, 'a.png')
}
check('image-only quote', renderQuoted([{ type: 'image', data: { url: 'https://x/y.png' } }]).images.length, 1)
check('no url -> no image', renderQuoted([{ type: 'image', data: { file: 'a.png' } }]).images.length, 0)
check('empty message', renderQuoted([]).text, '')

console.log('\n-- resolver --')
{
  const calls = []
  const r = createReplyResolver({
    getMsg: async (id) => {
      calls.push(id)
      return { status: 'ok', data: { message: [{ type: 'image', data: { url: 'https://x/1.png' } }] } }
    },
  })
  const out = await r.resolve(LIVE_2)
  check('resolves quoted', out.quoted.images.length, 1)
  check('reports replyId', out.replyId, '711379634')
  await r.resolve(LIVE_2)
  check('second lookup is cached', calls.length, 1)
  check('no reply marker -> undefined', await r.resolve('[CQ:at,qq=1] hi'), undefined)
}
{
  const r = createReplyResolver({ getMsg: async () => ({ status: 'failed', retcode: 100 }) })
  check('failed get_msg -> undefined (non-fatal)', await r.resolve(LIVE_2), undefined)
}
{
  const r = createReplyResolver({
    getMsg: async () => {
      throw new Error('message not found')
    },
  })
  check('throwing get_msg -> undefined (non-fatal)', await r.resolve(LIVE_2), undefined)
}
{
  const r = createReplyResolver({ getMsg: undefined })
  check('no getMsg capability -> undefined', await r.resolve(LIVE_2), undefined)
}
{
  // A withdrawn quoted message must not hang the turn.
  const r = createReplyResolver({
    getMsg: () => new Promise(() => {}),
    timeoutMs: 50,
  })
  check('timeout -> undefined', await r.resolve(LIVE_2), undefined)
}

console.log('\n-- payload composition --')
{
  const composed = composePayloadWithQuote('求这个定积分', {
    text: '∫₀¹ 1/(1+x²) dx',
    images: [{ url: 'https://x/1.png' }],
  })
  check('contains user words', composed.includes('求这个定积分'), true)
  check('contains quoted text', composed.includes('∫₀¹ 1/(1+x²) dx'), true)
  check('contains the image url', composed.includes('https://x/1.png'), true)
  check('tells the model how to read it', composed.includes('fetch_qq_image'), true)
  check('mentions the expiry fallback', composed.includes('重新发一次'), true)
  check('user words come before the quoted block', composed.indexOf('求这个定积分') < composed.indexOf('∫₀¹'), true)
}
{
  const composed = composePayloadWithQuote('这是什么', { text: '图里的题', images: [] })
  check('text-only quote has no image block', composed.includes('被引用的图片'), false)
}

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
